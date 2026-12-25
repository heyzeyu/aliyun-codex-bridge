// Build the Feishu-style per-command routing table. Only synthetic, offline CLI
// requests are sent to --cli-dry-run. No real profile, API write or CLI extension.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { variants, regionsFor } from './samples.mjs';
import { checkLocal } from './check-local.mjs';
const localChecks = [];
import { shapes } from './shapes.mjs';
import { scoped, privateOnly, annotate, dnsCommands } from './scoped.mjs';
import { endpointInfo } from '../mcp/endpoints.mjs';
import { available, nativeArgs, dryArgs, parseDry, generated } from '../mcp/native-input.mjs';
import { fromRegion } from '../mcp/fields.mjs';
import { custom } from '../mcp/policy.mjs';
const pkg = (n) => new URL('../mcp/' + n, import.meta.url);
const unpack = (p) => JSON.parse(gunzipSync(readFileSync(p)));
const catalog = unpack(pkg('catalog.json.gz'));
const dir = join(process.argv[2], catalog.version);
const base = { ...unpack(pkg('schema.json.gz')), ...unpack(pkg('expanded.json.gz')).schemas, ...custom };
const run = promisify(execFile);
const home = mkdtempSync(join(tmpdir(), 'aliyun-verify-'));
const env = { PATH: process.env.PATH, HOME: home, ALIBABA_CLOUD_CLI_TELEMETRY_DISABLE: '1' };
if ((await run('aliyun', ['version'], { env })).stdout.trim() !== catalog.version)
  throw Error('CLI version mismatch');
const routes = {},
  pending = [],
  failed = [],
  stats = {};
const state = join(dir, 'previews-v3.json');
const cache =
  existsSync(state) && !process.argv.includes('--fresh') ? JSON.parse(readFileSync(state)) : {};
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const privateAction =
  /Token$|TokenInfo$|DataKey|ConnectionTicket|SigningKey|EncryptionKey|LoginKey|SigninUrl|ClientCertificate|ConsoleAccess|ConnectionTicket|LoginSession|SignedLink|PreSigned|TicketForLogin|AccessKey|PrivateKey|Secret|Credential|KeyMaterial|Password|Passwd|Kubeconfig|OAuth|Passphrase|AuthToken|AccessToken|ApiKey|SessionToken|UserData|Decrypt|AssumeRole|GenerateDataKey|ClientKey|SignedUrl|LoginUrl|AuthCode|LoginProfile|DownloadURL|DownloadLink|KeyPair|SignInToken|VerificationCode|WebToken|TicketUrl|PreSigned|SsoToken|AuthInfo|GetToken|LoginToken|ConsoleUrl|ConnectionString|RevealKey|GetAuthorization|GetCertificate|RequestToken|ConsoleLogin/i;
const restricted =
  /pentest|attack|malware|exploit|vulnerab|webshell|shellcommand|execcommand|executecommand|invokecommand|sendcommand|runcommand|createcommand|runcommands|installagent|remotecommand|reverseShell|runscript|executescript|executesql|execscript|scanvul|portscan|wormtask|bruteforce|bypass/i;
const noGenericRead =
  /auth|activate|authorize|create|change|delete|modify|execute|rotate|refresh|validate|update|issue|invoke|send|release|renew|download|callback|trigger|transfer|approve|submit|install|restart|reset|publish|upload|verification|login|payload|decrypt|signurl|import|export|webhook|logon|presign|captcha|sendsms|sshkey|evaluate|shell|accesscode/i;
const important = new Set([
  'devops GetPipelineRun',
  'devops GetPipeline',
  'devops ListPipelines',
  'devops ListPipelineRuns',
  'devops ListRepositories',
  'devops ListOrganizations',
  'devops ListPipelineJobs',
  'devops ListPipelineJobHistorys',
  'r-kvstore DescribeDBInstanceNetInfo',
  'cdn DescribeRefreshTasks',
  'dms-enterprise GetDataExportOrderDetail',
  'dms-enterprise GetDataCorrectOrderDetail',
  'dms-enterprise GetSQLReviewCheckResultStatus',
]);
function classify(p, api, d, ram, meta, desc) {
  const cmd = p + ' ' + api;
  const readVerb = /^(?:Describe|Get|Query|List|Show|Count|Find|Search|BatchGet|View)[A-Z]/.test(api);
  if (important.has(cmd) && !ram.some((x) => ['update', 'create', 'delete'].includes(x))) return 'read';
  if (
    !readVerb ||
    noGenericRead.test(api) ||
    /发送验证码|授权码|登录凭|执行命令|执行任务|临时凭证|返回密钥/.test(desc || '')
  )
    return 'write';
  if (!['GET', 'POST'].includes(meta.method)) return 'write';
  if (!ram.every((x) => ['get', 'list', 'none', '?'].includes(x))) return 'write';
  if (d === 'read' || (!d && ram.length && ram.every((x) => ['get', 'list'].includes(x)))) return 'read';
  return 'write';
}
const seed = {
  NextToken: '0',
  nextToken: '0',
  Marker: '0',
  next_token: '0',
  pageToken: '0',
  logstore: 'demo-logs',
  project: 'demo-project',
  ObjectPath: 'https://cdn.example.com/demo.txt',
  DomainName: 'example.com',
  Type: 'A',
  RR: 'www',
  Value: '192.0.2.1',
  Status: 'ENABLE',
  DBName: 'example_db',
  CharacterSetName: 'utf8mb4',
  InstanceId: 'i-demo',
  BucketName: 'demo-bucket',
  IpAddress: '192.0.2.1',
  CidrBlock: '192.0.2.0/24',
  BillMonth: '202601',
  ZoneId: 'cn-hangzhou-i',
  DBInstanceId: 'rm-demo',
  StartTime: '2026-01-01T00:00:00Z',
  EndTime: '2026-01-01T00:10:00Z',
};
function sample(p) {
  const { type, name, constraints: c } = p;
  if (type === 'int' || type === 'float')
    return Number(c?.enum?.[0] ?? Math.max(Number(c?.minimum || 1), 1));
  if (type === 'bool') return false;
  if (name === 'body' || ['map', 'object', 'any'].includes(type)) return { Name: 'demo' };
  if (type === 'array') return ['demo'];
  if (c?.enum?.length) return String(c.enum[0]);
  if (c?.pattern && /\\d|0-9/.test(c.pattern) && !/[a-zA-Z]-[a-zA-Z]/.test(c.pattern)) return '12345678';
  if (p.location === 'host') return 'demo-project';
  return seed[name] || 'example';
}
const needsShapes = catalog.products.flatMap(({ code, version }) =>
  Object.entries(unpack(join(dir, 'args', code + '.json.gz')).actions)
    .filter(
      ([a, i]) =>
        !Object.hasOwn(base, code + ' ' + a) &&
        i.parameters.some((p) => p.serialization === 'repeatList'),
    )
    .map(([a]) => [code + ' ' + a, version]),
);
const lists = await shapes(needsShapes, dir, env, process.argv.includes('--fresh'));
for (const { code, version, commands } of catalog.products) {
  const file = join(dir, 'classification', code + '.json');
  const metadata = existsSync(file) ? JSON.parse(readFileSync(file)) : null;
  if (metadata && metadata.version !== version) throw Error('Mismatched source');
  const local = unpack(join(dir, 'args', code + '.json.gz'));
  if (local.version !== version) throw Error('Mismatched CLI');
  for (const [api, desc, old] of commands) {
    const cmd = code + ' ' + api;
    if (Object.hasOwn(base, cmd)) continue;
    const info = structuredClone(local.actions[api]),
      [effect, ram = [], deprecated] = metadata?.actions[api] || [];
    const mark = (route, reason) => {
      routes[cmd] = {
        route,
        reason,
        mode: 'catalog',
        ...(route === 'terminal'
          ? {
              inputs: info.parameters
                .filter((p) => p.required || p.location === 'path')
                .filter((p) => !fromRegion(p))
                .map(({ name, type, location }) => ({ name, type, location })),
              ...(info.parameters.some((p) => p.required && p.location === 'header')
                ? { requires_header: true }
                : {}),
            }
          : {}),
      };
      if (route === 'terminal')
        localChecks.push({ cmd, code, version, info: local.actions[api], route: routes[cmd] });
    };
    if (cmd === 'sls GetLogs') {
      mark('reference', 'use_GetLogsV2');
      continue;
    }
    if (old || deprecated) {
      mark('reference', 'deprecated');
      continue;
    }
    if (!info) {
      mark('reference', 'no_https_schema');
      continue;
    }
    if (!scoped(code, api) && (restricted.test(api) || ['agenticbas', 'ecs-workbench'].includes(code))) {
      mark('reference', 'restricted_operation');
      continue;
    }
    if (
      privateOnly.has(cmd) ||
      (privateAction.test(api) && !dnsCommands.has(cmd)) ||
      (!scoped(code, api) && ['kms', 'sts', 'cloudsso', 'eiam', 'yundun-bastionhost'].includes(code)) ||
      /访问凭证|密钥明文|私钥内容|临时令牌|免登录|登录凭证|免登地址/.test(desc)
    ) {
      mark('terminal', 'private_session');
      continue;
    }
    if (
      code === 'dms-enterprise' &&
      /^(?:CreateDataCorrectOrder|CreateSQLReviewOrder|CreateDataExportOrder|ApproveOrder)$/.test(api)
    )
      throw Error('Missing DMS adapter');
    // ESA Region here is an optional global/CDN scope, not the transport region.
    if (cmd === 'esa UpdateIPv6')
      info.parameters = info.parameters.map((p) =>
        p.name === 'Region' ? { ...p, source: 'api_scope', required: true } : p,
      );
    info.parameters = info.parameters.map((p) => annotate(p, code));
    let privateChild = false;
    for (const p of info.parameters) {
      const nested = lists[cmd]?.[p.name];
      if (!Array.isArray(nested) || !nested.length) continue;
      const members = nested.filter(
        (f) => available({ ...f, location: 'query' }, info) && !['KeyPair', 'Endpoint'].includes(f.name),
      );
      if (nested.some((f) => f.required && !members.includes(f)) || !members.length) {
        if (p.required) privateChild = true;
        else p.unavailable = true;
      } else p.members = members;
    }
    if (privateChild) {
      mark('terminal', 'private_session');
      continue;
    }
    info.parameters = info.parameters.filter((p) => !p.unavailable);
    const fields = info.parameters.filter((p) => available(p, info));
    if (
      info.parameters.some((p) => p.required && !available(p, info)) ||
      new Set(fields.map((p) => p.name)).size !== fields.length
    ) {
      mark('terminal', 'private_or_unsupported_field');
      continue;
    }
    const mode = classify(code, api, effect, ram, info, desc);
    const item = {
      route: 'native',
      mode,
      version,
      style: info.style,
      method: info.method,
      parameters: fields,
      operation: effect ?? 'unclassified',
      ram,
      ...(mode === 'write'
        ? {
            risk: /^(ram|resourcedirectorymaster|cloudsso|eiam|kms|yundun-bastionhost) /.test(cmd)
              ? 'permission'
              : 'high',
          }
        : {}),
    };
    const params = Object.fromEntries(
      fields
        .filter((p) => p.required && !fromRegion(p) && !generated(p))
        .map((p) => [p.name, sample(p)]),
    );
    const endpoint = endpointInfo(code, version);
    const key = hash([
      catalog.version,
      cmd,
      item,
      params,
      ...(endpoint.endpoint_source ? [endpoint] : []),
    ]);
    routes[cmd] = item;
    if (cache[cmd]?.key === key && cache[cmd].region) item.sample_region = cache[cmd].region;
    else pending.push({ cmd, item, params, key, code, endpoint });
  }
}
const regions = {};
let seen = 0;
async function verify() {
  while (pending.length) {
    const { cmd, item, params, key, code, endpoint } = pending.shift();
    let error = 'unsupported_shape';
    const candidates = endpoint.regions || regionsFor(item, regions[code]);
    const attempted = new Set();
    let extra;
    const issued = {};
    outer: for (const region of candidates) {
      for (let round = 0; round < 3; round++) {
        if (round && !extra) {
          let help;
          try {
            const { stdout } = await run(
              'aliyun',
              [
                ...cmd.split(' '),
                '--help-all',
                '--cli-ai-mode',
                '--language',
                'zh',
                '--auto-plugin-install',
                'false',
              ],
              { env, timeout: 12000, maxBuffer: 4194304 },
            );
            const doc = JSON.parse(stdout);
            if (doc.api.cmdFullName === cmd && doc.product.selectedVersion === item.version) help = doc;
          } catch {}
          extra = variants(item, help);
        }
        try {
          const argv = nativeArgs(item, round ? extra[round - 1] : params, region, undefined, issued);
          const marker = JSON.stringify([region, argv]);
          if (attempted.has(marker)) continue;
          attempted.add(marker);
          const { stdout } = await run('aliyun', dryArgs(cmd, region, argv), {
            timeout: 12000,
            maxBuffer: 4194304,
            env,
          });
          parseDry(stdout, item, cmd, region, argv);
          item.sample_region = region;
          regions[code] = region;
          cache[cmd] = { key, region, round };
          break outer;
        } catch (e) {
          if (/unknown endpoint for region/i.test(e.stderr || '')) {
            error = 'unknown_region';
            continue outer;
          }
          error = typeof e.code === 'string' ? e.code : 'cli_validation';
        }
      }
      if (error !== 'unknown_region') break;
    }
    if (!item.sample_region) {
      routes[cmd] = {
        ...item,
        mode: 'catalog',
        route: 'terminal',
        conditional: true,
        inputs: item.parameters
          .filter((p) => p.required && !fromRegion(p) && !generated(p))
          .map(({ name, type, location }) => ({ name, type, location })),
        risk: item.risk ?? 'high',
        reason: error,
      };
      failed.push([cmd, error]);
    }
    if (++seen % 1500 === 0) {
      writeFileSync(state, JSON.stringify(cache));
      console.log('remaining', pending.length, 'manual', failed.length);
    }
  }
}
console.log('Native offline checks', pending.length);
await Promise.all(Array.from({ length: 6 }, verify));
await checkLocal(localChecks, env, lists);
writeFileSync(state, JSON.stringify(cache));
rmSync(home, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
for (const x of Object.values(routes)) {
  const name = x.mode !== 'catalog' ? x.mode : x.route;
  stats[name] = (stats[name] || 0) + 1;
}
console.log(stats, failed.length, failed.slice(0, 6));
if (stats.read + stats.write < 19000 || failed.length > 500)
  throw Error('Incomplete verification, kept previous routes');
writeFileSync(
  pkg('native.json.gz'),
  gzipSync(JSON.stringify({ cli: catalog.version, routes }), { level: 9 }),
);
