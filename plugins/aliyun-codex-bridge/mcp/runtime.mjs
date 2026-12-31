import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { dryArgs, parseDry } from './native-input.mjs';
import { endpointArgs } from './endpoints.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile, access, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { catalog, check, Problem } from './catalog.mjs';
const exec = promisify(execFile);
const home = homedir();
export const safeProfile = (s) => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(s);
export const safeRegion = (s) =>
  typeof s === 'string' && /^[a-z][a-z0-9]{1,14}(?:-[a-z0-9]{1,24}){1,4}$/.test(s);
const hash = (s) => createHash('sha256').update(s).digest('hex');
const env = {
  HOME: home,
  PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
  LANG: 'en_US.UTF-8',
  ALIBABA_CLOUD_CLI_TELEMETRY_DISABLE: '1',
};
for (const key of [
  'TMPDIR',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'no_proxy',
  'USER',
  'LOGNAME',
  '__CF_USER_TEXT_ENCODING',
])
  if (process.env[key]) env[key] = process.env[key];

export async function profiles() {
  let conf;
  try {
    conf = JSON.parse(await readFile(home + '/.aliyun/config.json', 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw new Problem('CONFIG_UNREADABLE', '无法读取官方 CLI 配置。请检查本机权限及 JSON 格式。');
  }
  check(Array.isArray(conf.profiles), 'CONFIG_UNREADABLE');
  const seen = new Set();
  return conf.profiles
    .filter((p) => safeProfile(p?.name))
    .map((p) => {
      check(!seen.has(p.name), 'DUPLICATE_PROFILE', '检测到重复配置名。');
      seen.add(p.name);
      const oauth = p.mode === 'OAuth';
      const ready =
        oauth &&
        !!(p.oauth_refresh_token || p.oauth_access_token) &&
        ![
          'process_command',
          'endpoint',
          'source_profile',
          'sts_endpoint',
          'credentials_uri',
          'skip_secure_verify',
          'proxy',
        ].some((k) => p[k]);
      const info = {
        profile: p.name,
        active: p.name === conf.current,
        mode: oauth ? 'OAuth' : p.mode ? 'unsupported' : 'empty',
        site: ['CN', 'INTL'].includes(p.oauth_site_type) ? p.oauth_site_type : null,
        region: safeRegion(p.region_id) ? p.region_id : null,
        configured: ready,
      };
      // This non-serializable binding invalidates pending changes if local credentials are replaced.
      Object.defineProperty(info, 'binding', {
        value: hash(
          JSON.stringify([
            conf.current,
            p.name,
            p.oauth_site_type,
            p.access_key_id,
            p.oauth_refresh_token,
          ]),
        ),
      });
      return info;
    });
}
export function select(list, profile, region) {
  const entry = profile ? list.find((p) => p.profile === profile) : list.find((p) => p.active);
  check(
    entry?.configured,
    'LOGIN_REQUIRED',
    '指定配置没有可复用的 OAuth 登录，请检查配置名并使用 connect_aliyun。',
  );
  const location = region ?? entry.region;
  check(safeRegion(location), 'REGION_REQUIRED', '请指定有效的地域代码。');
  return { profile: entry.profile, region: location };
}
export function cliProblem(raw) {
  // Provider diagnostics can contain signed links, request headers or account data.
  if (/unknown endpoint for region/i.test(raw))
    return new Problem('REGION_UNSUPPORTED', '当前产品在所选地域没有可用接入点，请明确指定受支持地域。');
  if (
    /Forbidden|AccessDenied|NoPermission|not authorized|UnauthorizedOperation|PermissionDenied|无权|没有权限|权限不足/i.test(
      raw,
    )
  )
    return new Problem(
      'ACCESS_DENIED',
      '当前身份对此操作或资源无权限。固定原账号、地域和资源范围，核对 RAM 授权后再继续。',
    );
  if (
    /InvalidAccessKey|InvalidSecurityToken|ExpiredToken|TokenExpired|OAuth|credential|登录|刷新令牌/i.test(
      raw,
    )
  )
    return new Problem('LOGIN_REQUIRED', '凭证失效或不可用，请验证当前配置。');
  if (/safety.policy|confirm|确认|安全策略/i.test(raw))
    return new Problem('CLI_POLICY', '官方 CLI 策略要求人工确认或禁止该操作。');
  if (/throttl|TooManyRequests|限流/i.test(raw))
    return new Problem('THROTTLED', '服务限流，请稍后再查询。');
  if (/NoSuch|NotFound|NotExist|不存在/i.test(raw))
    return new Problem('NOT_FOUND', '资源或接口不存在，请检查区域和资源 ID。');
  if (/invalid|missing|malformed|parameter|参数/i.test(raw))
    return new Problem('INVALID_REQUEST', '云端拒绝了请求参数，请核对接口约束。SLS 请分别核对秒级时间窗、索引、search 和 sql。', { source: 'provider' });
  if (/plugin|插件/i.test(raw))
    return new Problem('PLUGIN_REQUIRED', '此操作需要额外的官方 CLI 组件，未自动安装。');
  if (/deadline|timeout|network|dial tcp|no such host|connection refused|socket|certificate/i.test(raw))
    return new Problem('NETWORK', '请求未能完成，请检查网络与服务可达性。');
  return new Problem('CLI_FAILED', 'CLI 返回错误，原始诊断已隐藏以保护凭证。');
}
export function parseBusiness(data) {
  check(data != null && typeof data === 'object', 'BAD_RESPONSE', '服务未返回预期的结构。');
  const code = data.Code ?? data.code;
  if (
    [false, 'false', 'False'].includes(data.Success ?? data.success) ||
    (code != null &&
      !/^(?:success|ok|200|0|20000)$/i.test(String(code)) &&
      (data.Message || data.message || data.Success !== undefined))
  )
    throw cliProblem(JSON.stringify(data));
  return data;
}
export function identityOf(data) {
  check(
    typeof data?.IdentityType === 'string' && data.AccountId && (data.PrincipalId || data.Arn),
    'IDENTITY_UNVERIFIED',
    'STS 没有返回完整身份。',
  );
  return {
    verified: true,
    identity_type: [
      'RAMUser',
      'AssumedRoleUser',
      'Account',
      'Root',
      'RootUser',
      'Role',
      'FederatedUser',
    ].includes(data.IdentityType)
      ? data.IdentityType
      : 'other',
    account_hint: '***' + String(data.AccountId).replace(/\D/g, '').slice(-4),
    principal_ref: hash(String(data.AccountId) + '/' + String(data.PrincipalId ?? data.Arn)).slice(
      0,
      12,
    ),
  };
}
export const ossPrefix = (scope) => [
  '--profile',
  scope.profile,
  '--region',
  scope.region,
  '--auto-plugin-install',
  'false',
  'ossutil',
];
export class AliyunCLI {
  async executable() {
    if (this.bin) return this.bin;
    for (const path of ['/opt/homebrew/bin/aliyun', '/usr/local/bin/aliyun', '/usr/bin/aliyun']) {
      try {
        await access(path, 1);
      } catch {
        continue;
      }
      const { stdout } = await exec(path, ['version'], { env, timeout: 8000, maxBuffer: 4096 }).catch(
        () => {
          throw new Problem('CLI_START_FAILED', '无法启动官方 CLI。');
        },
      );
      check(
        stdout.trim() === catalog.version,
        'VERSION_MISMATCH',
        '当前适配版本为 ' + catalog.version + '，请先核对本机版本和命令结构。',
      );
      this.bin = path;
      return path;
    }
    throw new Problem(
      'CLI_MISSING',
      '请安装官方 aliyun-cli ' + catalog.version + '。macOS 可用 Homebrew。',
    );
  }
  profiles() {
    return profiles();
  }
  async invoke(args, write = false) {
    const bin = await this.executable();
    try {
      const { stdout } = await exec(bin, args, {
        env,
        timeout: 30000,
        killSignal: 'SIGKILL',
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
      });
      try {
        return JSON.parse(stdout);
      } catch {
        throw new Problem('BAD_RESPONSE', 'CLI 未返回可识别的 JSON，请缩小查询范围。');
      }
    } catch (e) {
      if (write)
        throw new Problem(
          'MUTATION_OUTCOME_UNKNOWN',
          '无法判定变更结果，请按资源 ID 回读，勿重新提交。',
        );
      if (e instanceof Problem) throw e;
      if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
        throw new Problem('OUTPUT_LIMIT', '结果过大，请缩小分页或过滤范围。');
      if (e.killed) throw new Problem('TIMEOUT', 'CLI 查询超时。');
      throw cliProblem((e.stderr || '') + ' ' + (e.stdout || ''));
    }
  }
  async help(info) {
    const d = await this.invoke([
      ...info.command.split(' '),
      '--help-all',
      '--language',
      'zh',
      '--cli-ai-mode',
      '--auto-plugin-install',
      'false',
    ]);
    check(
      d.api?.cmdFullName === info.command &&
        d.product?.selectedVersion === info.version &&
        !d.result?.truncated,
      'SCHEMA_MISMATCH',
      '该 API 本地帮助与目录不一致。',
    );
    return d;
  }
  async preflight(cmd, region, argv, info) {
    const bin = await this.executable();
    const blank = await mkdtemp(join(tmpdir(), 'aliyun-preflight-'));
    try {
      const { stdout } = await exec(bin, dryArgs(cmd, region, argv), {
        env: { PATH: env.PATH, HOME: blank, ALIBABA_CLOUD_CLI_TELEMETRY_DISABLE: '1' },
        timeout: 15000,
        maxBuffer: 1024 * 1024,
      });
      return parseDry(stdout, info, cmd, region, argv);
    } catch (e) {
      if (e instanceof Problem) throw e;
      if (/unknown endpoint for region/i.test(e.stderr || '')) throw cliProblem(e.stderr);
      const field = String(e.stderr || '').match(/--([a-zA-Z0-9_.-]+)/)?.[1];
      throw new Problem(
        'PREFLIGHT_FAILED',
        '官方 CLI 无凭证预演失败，请核对参数、地域和接口版本。',
        info.parameters?.some((p) => p.name === field) ? { field } : undefined,
      );
    } finally {
      await rm(blank, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {});
    }
  }
  async request(scope, cmd, argv, write = false) {
    const args = [
      ...cmd.split(' '),
      '--profile',
      scope.profile,
      '--region',
      scope.region,
      '--cli-ai-mode',
      '--auto-plugin-install',
      'false',
      '--retry-count',
      '0',
      ...endpointArgs(cmd, scope.region),
      ...argv,
    ];
    return parseBusiness(await this.invoke(args, write));
  }
  async identity(scope) {
    return identityOf(await this.request(scope, 'sts GetCallerIdentity', []));
  }
  async oss(scope, args, write = false, plain = false) {
    const bin = await this.executable();
    // Prefix flags belong to the parent CLI. Trailing --profile may silently use its default.
    const prefix = ossPrefix(scope);
    if (!this.ossChecked) {
      const v = await exec(bin, [...prefix, 'version'], { env, timeout: 10000, maxBuffer: 4096 }).catch(
        () => null,
      );
      check(v?.stdout.trim() === '2.4.1', 'OSS_COMPONENT', '请先安装并核对官方 ossutil 2.4.1 扩展。');
      this.ossChecked = true;
    }
    try {
      const { stdout } = await exec(
        bin,
        [
          ...prefix,
          ...args,
          '--region',
          scope.region,
          '--retry-times',
          '0',
          ...(plain ? [] : ['--output-format', 'json']),
        ],
        { env, timeout: 65000, killSignal: 'SIGKILL', maxBuffer: 4194304 },
      );
      if (plain || (write && !stdout.trim())) return {};
      return parseBusiness(JSON.parse(stdout));
    } catch (e) {
      if (write)
        throw new Problem('MUTATION_OUTCOME_UNKNOWN', 'OSS 操作结果不明，请先核对目标，禁止重放。');
      const out = (e.stderr || '') + ' ' + (e.stdout || '');
      if (
        /NoSuchKey|NoSuchVersion|Status Code:\s*404|StatusCode[=: ]+404/i.test(out) &&
        !/NoSuchBucket/i.test(out)
      )
        throw new Problem('NO_OBJECT', '未找到指定对象或版本。');
      if (e instanceof Problem) throw e;
      throw cliProblem(out);
    }
  }
  async login(profile) {
    const bin = await this.executable();
    return spawn(bin, ['configure', '--mode', 'OAuth', '--profile', profile], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });
  }
}
