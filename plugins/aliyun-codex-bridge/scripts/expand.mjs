// Intersect pinned CLI help with the public OpenAPI operation AND RAM action type.
// A verb alone is insufficient. Fall back to discovery on conflicts and sensitive workflows.
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { allowed, regionKeys } from '../mcp/fields.mjs';
const pkg = (name) => new URL('../mcp/' + name, import.meta.url);
const catalog = JSON.parse(gunzipSync(readFileSync(pkg('catalog.json.gz'))));
const base = JSON.parse(gunzipSync(readFileSync(pkg('schema.json.gz'))));
const dir = join(process.argv[2], catalog.version);
const skip = new Set([
  'dms-enterprise',
  'sts',
  'ram',
  'kms',
  'cloudsso',
  'eiam',
  'idaas',
  'bastionhost',
  'yundun-bastionhost',
  'aliyunid',
  'alibabacloudsts',
  'sls',
  'cloudshell',
  'openapi',
  'actiontrail',
  'ecs-workbench',
  'vault',
  'secret',
  'privatelink-auth',
]);
const unsafe =
  /secret|password|credential|token|keypair|privatekey|accesskey|apikey|publickey|userData|session|certificate|signin|login|kubeconfig|authenticat|authoriz|connectionstring|clientkey|signature|signed|presign|download|upload|webhook|callback|decrypt|encrypt|assume|console|activation|ticket|verification|captcha|ssh|shell|command|script|codecontent|functioncode|accessconfig|configmap|pipelineconfig|taskconfig|sourcecode|templatecontent|invocation|remoteconnect|proxyurl|keymaterial|securitykey|sql|execute|evaluation|payload|send|maildetail|contact|phone|mobile|messagebody|sampledata|samplerecord|logdetail|getlogs|[a-z]url|creds|(^get|^list|^describe)(keys?|value|config|accountinfo|object|file|artifact|repoauth|userdata|data|records?|rows?|document|content|plaintext|modeloutput|identity|code|login|serviceaccount)(s|detail|info)?$/i;
const denyDesc =
  /密码|私钥|密钥|口令|凭证|临时令牌|授权码|验证码|密文|明文|免登|登录地址|签名地址|下载链接|连接串|连接字符串|发送短信|用户数据|访问令牌|登录凭据|访问凭据|执行脚本|执行命令|触发任务|执行任务|生成签名|重置密码|配置文件内容/;
const schemas = {},
  rules = {},
  unavailable = [];
const exclusions = new Set(JSON.parse(readFileSync(new URL('./unsupported.json', import.meta.url))));
const requiredPathCommands = new Set([
  'iacservice GetModuleVersionCode',
  'iacservice GetStackTriggerResult',
]);
for (const p of catalog.products) {
  if (skip.has(p.code) || !p.commands.length) continue;
  const meta = join(dir, 'classification', p.code + '.json'),
    args = join(dir, 'args', p.code + '.json.gz');
  if (!existsSync(meta) || !existsSync(args)) {
    unavailable.push(p.code);
    continue;
  }
  const d = JSON.parse(readFileSync(meta)),
    local = JSON.parse(gunzipSync(readFileSync(args)));
  if (d.version !== p.version || local.version !== p.version) throw Error('Version mismatch ' + p.code);
  const named = [];
  for (const [api, desc, old] of p.commands) {
    const command = p.code + ' ' + api,
      info = local.actions[api];
    const [effect, ram = [], deprecated] = d.actions[api] || [];
    if (
      exclusions.has(command) ||
      /Pentest|Shell|Login|Otp|Reset|UserInfo|AccountConfiguration|FileContent|GetHostAccount|PrivateAccess|Secret|Logon|Signature|Vulnerability|Vuln|Exploit|Get.*PolicyDocument|VerifyCode|SourceCredentials/i.test(
        api,
      ) ||
      old ||
      deprecated ||
      !info ||
      base[command] ||
      unsafe.test(api) ||
      denyDesc.test(desc) ||
      !ram.length
    )
      continue;
    // The CLI marks these URI template fields optional in help.
    const params = requiredPathCommands.has(command)
      ? info.parameters.map((p) => p.location === 'path' ? { ...p, required: true } : p)
      : info.parameters;
    if (params.some((x) => x.required && !allowed(x, true))) continue;
    const usable = params.filter((x) => allowed(x, true));
    if (new Set(usable.map((x) => x.name.toLowerCase())).size !== usable.length) continue;
    const schema = {
      version: p.version,
      parameters: usable,
      ...(params.some((x) => x.name === 'NextToken' && x.type === 'string' && x.location === 'query')
        ? { nextToken: true }
        : {}),
    };
    if (
      effect === 'read' &&
      ram.every((x) => x === 'get' || x === 'list') &&
      /^(Describe|List|Get|Query|Show|Count|Find|Search|BatchGet)[A-Z]/.test(api) &&
      ((info.style === 'RPC' && ['GET', 'POST'].includes(info.method)) ||
        (info.style === 'ROA' && info.method === 'GET'))
    ) {
      schemas[command] = schema;
    } else if (
      (effect === 'write' || effect === 'readAndWrite') &&
      ram.every((x) => x === 'update') &&
      info.style === 'RPC' &&
      info.method === 'POST'
    ) {
      const matched =
        /^(?:Update|Modify|Set)([A-Z][a-zA-Z0-9]*?)(?:Name|Description|Remark|Attributes?)$/.exec(api);
      if (matched) named.push({ command, api, resource: matched[1], schema });
    }
  }
  for (const { command, resource, schema } of named) {
    if (!['alb', 'amqp-open', 'ecs', 'emr', 'epg', 'ga', 'gwlb', 'nlb', 'vpc'].includes(p.code))
      continue;
    const id = resource + 'Id',
      field = schema.parameters.find(
        (x) =>
          x.type === 'string' &&
          [
            resource + 'Name',
            resource + 'Description',
            resource + 'Remark',
            'Description',
            'Remark',
            'Name',
          ].includes(x.name) &&
          (!/(Name|Description|Remark)$/.test(command) || command.endsWith(x.name)),
      );
    if (
      schema.parameters.some((x) => /\./.test(x.name)) ||
      !field ||
      !schema.parameters.some((x) => x.name === id && x.type === 'string') ||
      schema.parameters.some(
        (x) => x.required && !regionKeys.has(x.name) && ![id, field.name].includes(x.name),
      )
    )
      continue;
    const read = [
      'Get' + resource,
      'Describe' + resource + 'Attribute',
      'Describe' + resource,
      'Get' + resource + 'Attribute',
      'Describe' + resource + 'Detail',
    ]
      .map((a) => p.code + ' ' + a)
      .find((c) => {
        const ps = (base[c] || schemas[c])?.parameters;
        return (
          ps?.some((x) => x.name === id && x.type === 'string') &&
          ps.every((x) => !x.required || x.name === id || regionKeys.has(x.name))
        );
      });
    if (!read) continue;
    schemas[command] = schema;
    rules[command] = { id, fields: [field.name], read, exact: true };
  }
}
if (Object.keys(schemas).length < 1000 || unavailable.length > 35)
  throw Error('Incomplete inputs. Refusing to replace the index.');
console.log({
  schemas: Object.keys(schemas).length,
  write: Object.keys(rules).length,
  unavailable,
  rules: Object.keys(rules),
});
writeFileSync(
  pkg('expanded.json.gz'),
  gzipSync(JSON.stringify({ cli: catalog.version, schemas, rules }), { level: 9 }),
);
