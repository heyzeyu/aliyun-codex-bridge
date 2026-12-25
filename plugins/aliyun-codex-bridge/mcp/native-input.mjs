import { check } from './problem.mjs';
import { regionKeys, fromRegion } from './fields.mjs';
import { clean } from './results.mjs';
import { randomUUID } from 'node:crypto';
import { endpointArgs, endpointFor } from './endpoints.mjs';
const reserved = new Set(
  'profile region language version output yes help helpall helpsearch mode configpath accesskeyid accesskeysecret ststoken stsregion stsendpoint ramrolename ramrolearn sourceprofile rolesessionname externalid privatekey keypairname readtimeout connecttimeout retrycount skipsecureverify expiredseconds processcommand oidcproviderarn oidctokenvalue oidctokenfile ssosession cloudssosigninurl cloudSSOAccessConfig cloudSSOAccountId oauthSiteType endpointtype endpoint externalaccounttype autoplugininstall autoplugininstallenablepre bearertoken bearertokenheaderkey secure force header body pager waiter dryrun estimatecost estimatecostcontext quiet loglevel method configfile proxy logfile useragent action signature realLoginUserUid resourceOwnerId ownerid resourceowneraccount owneraccount'
    .toLowerCase()
    .split(' '),
);
const compact = (k) => k.replace(/[-._]/g, '').toLowerCase();
const secret =
  /(?:password|passwd|passphrase|secret|accesskey|token|authenticat|authorization|privatekey|keymaterial|credential|apiKey|clientkey|cookie|signature|kubeconfig|keypair|loginuseruid|securitykey|bearer|sessionid|webhook|userdata|initializationcommand|shellscript|commandcontent|trustpolicy|policydocument|connectionstring|^pwd$|^sshkey$|^processcommand$|^script$|^command$|^cmd$|^passwordhash$)/i;
export const pagination = /^(next[_-]?token|marker|nextmarker|continuationtoken|pagetoken)$/i;
// Exact, case-sensitive API fields. Lowercase CLI options remain reserved.
const business = new Set([
  'Version',
  'Language',
  'Output',
  'Mode',
  'EndpointType',
  'DryRun',
  'dryRun',
  'Body',
  'Method',
  'Profile',
  'ConnectionStringPrefix',
  'AuthorizationRuleId',
  'SignatureId',
  'SignatureName',
  'AuthorizationId',
  'AuthenticatorType',
  'AuthenticationType',
  'AuthorizationType',
  'WebhookId',
  'WebhookName',
  'CookieName',
  'TokenVaultName',
  'AuthorizationRuleIds',
  'Endpoint.Type',
  'Proto',
]);
export const generated = (p) =>
  p.required === true &&
  p.type === 'string' &&
  ((/^(ClientToken|clientToken)$/.test(p.name) &&
    ['query', 'body'].includes(p.location) &&
    /幂等|请求标识|客户端token/i.test(p.help || '')) ||
    (p.location === 'header' && ['Idempotency-Key', 'requestId'].includes(p.name)));
export function available(p, info) {
  if (generated(p)) return true;
  if (p.location === 'header')
    return p.name === 'workspace' && p.type === 'string' && info.style === 'ROA';
  if (business.has(p.name) && ['query', 'body', 'formData'].includes(p.location)) return true;
  if (
    p.source === 'dns_name' &&
    /^(?:Current|New)?ConnectionString$/.test(p.name) &&
    p.type === 'string' &&
    ['query', 'body'].includes(p.location)
  )
    return true;
  if (
    p.source === 'resource_id' &&
    /^(?:sessionId|SessionId)$/.test(p.name) &&
    p.type === 'string' &&
    ['query', 'path', 'body'].includes(p.location)
  )
    return true;
  if (p.name === 'Region' && p.type === 'array' && p.source === 'region_collection')
    return p.location === 'query';
  if (regionKeys.has(p.name)) return p.type === 'string' && p.location !== 'header';
  if (p.location === 'header' || !['query', 'body', 'formData', 'host', 'path'].includes(p.location))
    return false;
  if (p.name === 'body') return info.style === 'ROA' && p.location === 'body' && info.method !== 'GET';
  if (pagination.test(p.name))
    return (
      (p.location === 'query' && p.type === 'string') ||
      (p.location === 'body' && p.type === 'int' && p.required)
    );
  const name = compact(p.name);
  return (
    /^[A-Za-z][A-Za-z0-9_.-]{0,100}$/.test(p.name) &&
    !secret.test(name) &&
    !reserved.has(name) &&
    !/^cli-/i.test(p.name) &&
    !['constructor', 'prototype', 'proto'].includes(name)
  );
}
function guard(x, depth = 0) {
  check(depth <= 12, 'INPUT_LIMIT');
  if (x === null || typeof x === 'boolean') return;
  if (typeof x === 'number') {
    check(Number.isFinite(x) && (!Number.isInteger(x) || Number.isSafeInteger(x)), 'INVALID_NUMBER');
    return;
  }
  if (Array.isArray(x)) {
    check(x.length <= 100, 'INPUT_LIMIT');
    for (const v of x) guard(v, depth + 1);
    return;
  }
  if (typeof x === 'object') {
    check(
      Object.getPrototypeOf(x) === Object.prototype && Object.keys(x).length <= 150,
      'INVALID_OBJECT',
    );
    for (const [k, v] of Object.entries(x)) {
      const key = compact(k);
      check(
        k.length > 0 &&
          k.length <= 250 &&
          !/[\x00-\x1f\x7f\\]|^[-@]|(?:^|\/)\.\.(?:\/|$)/.test(k) &&
          ![
            'proto',
            'constructor',
            'prototype',
            'endpoint',
            'configpath',
            'profile',
            'sourceprofile',
            'realloginuseruid',
            'skipsecureverify',
            'resourceownerid',
            'ownerid',
            'oidcproviderarn',
          ].includes(key) &&
          !secret.test(key) &&
          clean(k) === k,
        'RESERVED_FIELD',
        '请勿传入密钥、身份覆盖、脚本或 CLI 选项。',
      );
      if (/^(name|key|tagkey)$/i.test(k) && typeof v === 'string')
        check(!secret.test(compact(v)), 'PRIVATE_VALUE');
      guard(v, depth + 1);
    }
    return;
  }
  check(
    typeof x === 'string' &&
      x.length <= 10000 &&
      clean(x) === x &&
      !/[\x00-\x1f\x7f\\]|^\s*(?:@|--?|~\/|file:|https?:\/\/[^/]*@|\/(?:Users|tmp|etc|private|home|proc|dev|var|Volumes)(?:\/|$))|(?:^|[\s/])\.\.(?:\/|$)|(?:^|\s)(?:file:\/\/|@\S+\/)|(?:^|\s)https?:\/\/\S*\?/i.test(
        x,
      ),
    'UNSAFE_VALUE',
    '避免本地路径、CLI 标记、嵌入凭据和带签名的链接。',
  );
  if (/^\s*[\[{]/.test(x)) {
    let decoded;
    try {
      decoded = JSON.parse(x);
    } catch {
      check(false, 'INVALID_JSON', '请用结构化 JSON 传入复合参数。');
    }
    guard(decoded, depth + 1);
  }
}
function scalar(p, v) {
  const test = (b) => check(b, 'INVALID_PARAMETER', '字段类型、枚举或范围不正确。请检查 ' + p.name);
  if (p.name === 'body') test(v !== null && typeof v === 'object' && Object.keys(v).length > 0);
  else if (p.type === 'int') test(Number.isSafeInteger(v));
  else if (p.type === 'float') test(Number.isFinite(v));
  else if (p.type === 'bool') test(typeof v === 'boolean');
  else if (p.type === 'string')
    test(
      (typeof v === 'string' && v.trim().length > 0) ||
        ((p.location === 'body' || p.location === 'query') && v !== null && typeof v === 'object'),
    );
  else if (p.type === 'array') test(Array.isArray(v) && v.length > 0);
  else if (['map', 'object'].includes(p.type))
    test(v !== null && typeof v === 'object' && !Array.isArray(v));
  else test(p.type === 'any');
  if (p.location === 'path')
    test(/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,200}$/.test(String(v)) && !String(v).includes('..'));
  if (p.location === 'host') test(typeof v === 'string' && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(v));
  const c = p.constraints ?? {};
  if (c.enum?.length) test(Array.isArray(c.enum) && c.enum.map(String).includes(String(v)));
  if (typeof v === 'number') {
    if (c.minimum != null) test(v >= Number(c.minimum));
    if (c.maximum != null) test(v <= Number(c.maximum));
  }
  if (/^(page_?size|max_?results|limit|pageRecordCount)$/i.test(p.name))
    test(/^[1-9]\d{0,2}$/.test(String(v)) && Number(v) <= 100);
  if (typeof v === 'number') test(v >= 0);
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}
function repeat(out, path, v, depth = 0) {
  check(depth < 8, 'INPUT_LIMIT');
  if (Array.isArray(v)) {
    check(v.length > 0 && v.length <= 100, 'INVALID_ARRAY');
    v.forEach((val, i) => repeat(out, path + '.' + (i + 1), val, depth + 1));
    return;
  }
  if (typeof v === 'object' && v) {
    check(Object.keys(v).length > 0, 'INVALID_ARRAY');
    for (const [k, val] of Object.entries(v)) {
      check(/^[a-zA-Z_][a-zA-Z0-9_]{0,80}$/.test(k), 'INVALID_ARRAY');
      repeat(out, path + '.' + k, val, depth + 1);
    }
    return;
  }
  check(v != null && String(v).length && !String(v).startsWith('-'), 'INVALID_ARRAY');
  out.push('--' + path, String(v));
}
export function nativeArgs(info, parameters, region, token, issued = {}) {
  check(info && ['read', 'write'].includes(info.mode), 'CATALOG_ONLY');
  check(
    parameters &&
      typeof parameters === 'object' &&
      !Array.isArray(parameters) &&
      Object.keys(parameters).length <= 100,
    'INVALID_ARGUMENT',
  );
  const byName = new Map(info.parameters.map((p) => [p.name, p]));
  for (const [k, v] of Object.entries(parameters)) {
    const p = byName.get(k);
    check(
      p && available(p, info) && !fromRegion(p) && !generated(p),
      'UNKNOWN_PARAMETER',
      '请只传 describe 列出的业务参数，地域使用外层 region。',
    );
    if (p.source === 'dns_name')
      check(
        typeof v === 'string' &&
          v.length <= 253 &&
          /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+aliyuncs\.com$/i.test(v),
        'INVALID_HOST',
        '请只提供云数据库域名，不接收连接串或密码。',
      );
    if (k === 'ConnectionStringPrefix')
      check(typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/i.test(v), 'INVALID_HOST');
    if (p.location === 'header' || p.source === 'resource_id')
      check(typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(v), 'INVALID_IDENTIFIER');
    if (pagination.test(k) && p.type === 'string')
      check(
        typeof v === 'string' && /^[A-Za-z0-9+/_=.%-]{1,4096}$/.test(v) && !v.startsWith('-'),
        'INVALID_CURSOR',
      );
    else guard(v);
    if (p.members) {
      check(Array.isArray(v), 'INVALID_ARRAY');
      for (const entry of v) {
        check(
          entry && typeof entry === 'object' && !Array.isArray(entry) && Object.keys(entry).length > 0,
          'INVALID_ARRAY',
        );
        check(
          Object.keys(entry).every((name) => p.members.some((f) => f.name === name)),
          'UNKNOWN_PARAMETER',
          '请检查数组子字段 ' + k,
        );
        for (const f of p.members) {
          check(
            !f.required || Object.hasOwn(entry, f.name),
            'MISSING_PARAMETER',
            '缺少数组子字段 ' + k + '.' + f.name,
          );
        }
      }
    }
  }
  const args = [];
  for (const p of info.parameters) {
    const k = p.name;
    let v = Object.hasOwn(parameters, k) ? parameters[k] : undefined;
    if (fromRegion(p)) v = p.source === 'region_collection' ? [{ RegionId: region }] : region;
    if (generated(p)) {
      if (!Object.hasOwn(issued, k)) issued[k] = randomUUID();
      v = issued[k];
      check(typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v), 'INVALID_REQUEST_ID');
    }
    if (pagination.test(k) && token?.name === k) v = token.value;
    if (v === undefined) {
      check(!p.required, 'MISSING_PARAMETER', '缺少业务字段 ' + k);
      continue;
    }
    check(available(p, info), 'RESERVED_FIELD');
    const s = scalar(p, v);
    if (p.location === 'header') args.push('--header', k + '=' + s);
    else if (p.serialization === 'repeatList' && p.type === 'array') repeat(args, k, v);
    else args.push('--' + k, s);
  }
  check(args.length <= 1200 && JSON.stringify(args).length <= 80000, 'INPUT_LIMIT');
  return args;
}
export const dryArgs = (cmd, region, argv) => [
  ...cmd.split(' '),
  '--region',
  region,
  '--cli-ai-mode',
  '--auto-plugin-install',
  'false',
  '--retry-count',
  '0',
  '--cli-dry-run',
  ...endpointArgs(cmd, region),
  ...argv,
];
export function parseDry(stdout, info, cmd, region, argv = []) {
  const get = (k) => stdout.match(new RegExp('^' + k + ':\\s+(\\S+)', 'm'))?.[1];
  const style = get('Style'),
    method = get('Method'),
    action = get('Action'),
    path = get('Pathname');
  const pinned = endpointFor(cmd, region);
  if (pinned) check(get('Endpoint') === pinned, 'DRY_RUN_MISMATCH', '预演接入点和指定地域不一致。');
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--header') {
      const [name, value] = argv[i + 1].split('=');
      check(
        stdout.split('\n').some((line) => {
          const [k, v] = line.trim().split(': ');
          return k.toLowerCase() === name.toLowerCase() && v === value;
        }),
        'DRY_RUN_MISMATCH',
        '预演缺少指定业务请求头。',
      );
    }
    const key = argv[i].slice(2);
    if (business.has(key) && info.parameters?.some((p) => p.name === key && p.location === 'query'))
      check(
        stdout.split('\n').some((line) => line.trim().startsWith(key + ' = ')),
        'DRY_RUN_MISMATCH',
        '业务字段未传给目标 API。',
      );
  }
  check(
    style === info.style &&
      method === info.method &&
      get('Endpoint') &&
      (!action || action === cmd.split(' ')[1]) &&
      (!get('Version') || get('Version') === info.version) &&
      (style === 'RPC' ? !!action : !!path && !/[\[\]{}]|(?:^|\/)\.\.(?:\/|$)/.test(path)),
    'DRY_RUN_MISMATCH',
    '官方预演的目标或方法与固定目录不符。',
  );
  return {
    method,
    style,
    version: info.version,
    compiled: true,
    ...(pinned ? { endpoint: pinned } : {}),
  };
}
