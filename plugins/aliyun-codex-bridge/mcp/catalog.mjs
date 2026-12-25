import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { allowed, regionKeys, fromRegion } from './fields.mjs';
import { endpointInfo } from './endpoints.mjs';
import { nativeArgs, generated } from './native-input.mjs';
import { reads, writes, mode, custom, expanded, lifecycle, native, index } from './policy.mjs';

import { check } from './problem.mjs';
export { Problem, check } from './problem.mjs';
const unpack = (name) => JSON.parse(gunzipSync(readFileSync(new URL(name, import.meta.url))));
export const catalog = unpack('catalog.json.gz');
check(expanded.cli === catalog.version, 'INDEX_MISMATCH');
check(!index.cli || index.cli === catalog.version, 'INDEX_MISMATCH');
const schemas = { ...expanded.schemas, ...unpack('schema.json.gz') };
export const entries = new Map();
const products = [];
let deprecated = 0;
for (const { code, name, commands, version, distribution } of catalog.products) {
  endpointInfo(code, version);
  let read = 0,
    write = 0;
  for (const [api, description, old] of commands) {
    const command = code + ' ' + api,
      effect = mode(command);
    if (effect === 'read') read++;
    if (effect === 'write') write++;
    if (old) deprecated++;
    check(!entries.has(command), 'CATALOG_CONFLICT');
    const routing = native[command];
    const execution =
      effect === 'read'
        ? 'read'
        : effect === 'write'
          ? 'confirm'
          : routing?.local_check === 'compiled'
            ? 'local'
            : undefined;
    const availability = execution
      ? 'verified'
      : routing?.conditional
        ? 'conditional'
        : routing?.route === 'terminal'
          ? 'manual_review'
          : 'reference';
    entries.set(command, {
      ...(execution ? { execution } : {}),
      availability,
      command,
      product: code,
      description: writes.has(command)
        ? '仅允许修改单个资源的以下字段 — ' + writes.get(command).fields.join('、')
        : custom[command]
          ? custom[command][1] + ' · ' + description
          : description,
      ...(custom[command] ? { tool: custom[command][0] } : {}),
      version,
      mode: effect,
      route: custom[command] ? 'workflow' : (native[command]?.route ?? 'bridge'),
      ...(native[command]?.reason ? { reason: native[command].reason } : {}),
      ...(effect === 'write'
        ? {
            risk:
              native[command]?.risk ??
              (writes.has(command)
                ? 'metadata'
                : command === 'dms-enterprise CreateOrder'
                  ? 'permission'
                  : 'high'),
          }
        : {}),
      ...(old ? { deprecated: true } : {}),
    });
  }
  products.push({ code, name, version, distribution, count: commands.length, read, write });
}
for (const cmd of Object.keys(custom))
  check(entries.has(cmd) && !entries.get(cmd).deprecated, 'BAD_ADAPTER', cmd);
for (const cmd of [...reads, ...writes.keys(), ...lifecycle.keys()]) {
  const info = entries.get(cmd);
  check(
    info &&
      !info.deprecated &&
      info.version === schemas[cmd]?.version &&
      !(reads.has(cmd) && writes.has(cmd)),
    'POLICY_MISMATCH',
  );
}
export const coverage = {
  cli: catalog.version,
  products: products.length,
  commands: entries.size,
  deprecated,
  extensions: catalog.extensions.length,
  terminal: Object.values(native).filter((x) => x.route === 'terminal').length,
  conditional: Object.values(native).filter((x) => x.conditional).length,
  local_verified: Object.values(native).filter((x) => x.local_check === 'compiled').length,
  local_unverified: Object.values(native).filter(
    (x) => x.route === 'terminal' && !x.conditional && x.local_check !== 'compiled',
  ).length,
  reference: Object.values(native).filter((x) => x.route === 'reference').length,
  native_reads: Object.values(native).filter((x) => x.mode === 'read').length,
  guarded: Object.values(native).filter((x) => x.mode === 'write').length,
  executable_products: products.filter((p) => p.read || p.write).length,
  reads: products.reduce((s, p) => s + p.read, 0),
  writes: products.reduce((s, p) => s + p.write, 0),
  catalog_only: entries.size - products.reduce((s, p) => s + p.read + p.write, 0),
};
export function page(items, offset = 0, limit = 20) {
  return {
    total: items.length,
    offset,
    items: items.slice(offset, offset + limit),
    next_offset: offset + limit < items.length ? offset + limit : null,
  };
}
export function discover({
  product,
  kind,
  query = '',
  mode: filter,
  route,
  execution,
  availability,
  offset,
  limit,
}) {
  kind ??= product || query || filter || route || execution || availability ? 'commands' : 'products';
  check(
    !product || products.some((x) => x.code === product),
    'UNKNOWN_PRODUCT',
    '产品代码没有收录，请按名称搜索产品。',
  );
  const q = query.trim().toLowerCase().split(/\s+/);
  let rows =
    kind === 'products'
      ? products
      : kind === 'extensions'
        ? catalog.extensions.map((e) =>
            e.name === 'ossutil'
              ? {
                  ...e,
                  tools: [
                    'browse_aliyun_oss',
                    'preview_aliyun_oss_transfer',
                    'preview_aliyun_oss_batch',
                  ],
                  version: '2.4.1',
                }
              : { ...e, route: 'terminal', tool: 'prepare_aliyun_terminal' },
          )
        : [...entries.values()];
  const names = new Map(products.map((p) => [p.code, p.name]));
  rows = rows.filter((r) => {
    if (product && product !== (r.product ?? r.code)) return false;
    if (filter && r.mode !== filter) return false;
    if (route && r.route !== route) return false;
    if (execution && r.execution !== execution) return false;
    if (availability && r.availability !== availability) return false;
    const line = [r.command, r.name, r.code, r.description, names.get(r.product)]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return q.every((word) => line.includes(word));
  });
  if (kind === 'commands') {
    const score = (x) => Number(x.mode === 'catalog') * 2 + Number(!!x.deprecated);
    rows.sort((a, b) => score(a) - score(b));
  }
  return { coverage, kind, ...page(rows, offset, limit) };
}
function enabled(cmd, p) {
  const policy = writes.get(cmd) ?? lifecycle.get(cmd);
  if (policy) return regionKeys.has(p.name) || [policy.id, ...(policy.fields || [])].includes(p.name);
  return allowed(p, Object.hasOwn(expanded.schemas, cmd));
}
export function schemaFor(command) {
  const info = entries.get(command);
  check(info, 'UNKNOWN_COMMAND', '请使用发现工具给出的完整命令。');
  check(
    !custom[command] && info.mode !== 'catalog',
    'CATALOG_ONLY',
    '该命令只能检索和查看参数，未开放执行。',
  );
  if (native[command]) return native[command].parameters;
  return schemas[command].parameters.filter((p) => enabled(command, p));
}
export function localGuidance(command) {
  const d = native[command];
  if (d?.route !== 'terminal') return {};
  const reasons = {
    compiled: '本机参数文件已通过合成预演。实际参数仅交本人在本机终端输入，须再次核对。',
    external_header: '需要产品专用请求头或二进制协议。终端仅显示帮助，请由本人在官方控制台处理。',
    cli_conflict: '必填项与 CLI 全局参数冲突。终端仅显示帮助，请在产品控制台处理。',
    unknown_region: '当前 CLI 未能解析样例地域。需核实产品支持的地域和接入点。禁止自行覆盖服务地址。',
    requires_input: '合成参数未通过，须用实际业务参数在本机预演。通过前不能提交。',
  };
  const status = d.local_check ?? (d.reason === 'unknown_region' ? 'unknown_region' : 'requires_input');
  return {
    local_check: status,
    local_required: d.inputs ?? [],
    local_guidance: reasons[status],
    ...(d.local_region ? { local_verified_region: d.local_region } : {}),
  };
}
export async function describe({ command, offset, limit, query = '', detail = 'schema' }, cli) {
  const info = entries.get(command);
  check(info, 'UNKNOWN_COMMAND', '请先检索完整命令。');
  if (detail === 'help') {
    const d = await cli.help(info);
    return {
      ...info,
      mode: info.mode,
      help_only: true,
      operation: d.api.operation,
      description: String(d.api.description || info.description).slice(0, 2500),
      parameters: page(
        (d.parameterSets?.camel ?? [])
          .filter((p) => p.name.toLowerCase().includes(query.toLowerCase()))
          .map((p) => ({
            name: p.name,
            type: p.type,
            required: p.required,
            location: p.location,
            help: p.help?.slice(0, 360),
          })),
        offset,
        limit,
      ),
    };
  }
  if (custom[command])
    return {
      ...info,
      restricted: true,
      executable: true,
      usage: custom[command][1],
      parameters_source: 'tools/list',
      ...(info.mode === 'write' ? { risk: info.risk, confirmation: true } : {}),
    };
  const ext = native[command];
  if (ext?.route === 'terminal' || ext?.route === 'reference')
    return {
      ...info,
      executable: false,
      ...localGuidance(command),
      ...endpointInfo(info.product, info.version),
      ...(ext.reason === 'use_GetLogsV2'
        ? { replacement: 'sls GetLogsV2', replacement_tool: 'query_aliyun_logs' }
        : {}),
      ...(ext.conditional
        ? {
            conditional_preflight: 'call_aliyun_openapi',
            risk: ext.risk,
            parameters: page(
              ext.parameters.filter(
                (p) => !generated(p) && p.name.toLowerCase().includes(query.toLowerCase()),
              ),
              offset,
              limit,
            ),
            required: ext.parameters
              .filter((p) => p.required && !fromRegion(p) && !generated(p))
              .map((p) => p.name),
          }
        : {}),
      tool: ext.route === 'terminal' ? 'prepare_aliyun_terminal' : null,
      detail_hint: '使用 detail=help 查看原生字段。私密参数不得传入对话。',
    };
  const rule = writes.get(command) ?? lifecycle.get(command);
  let params;
  if (info.mode === 'catalog') {
    const d = await cli.help(info);
    params = (d.parameterSets?.camel || []).map(({ name, type, required, help, location }) => ({
      name,
      type,
      required,
      location,
      help: help
        ?.replace(/https?:\/\/\S+/g, '')
        .replace(/\s+/g, ' ')
        .slice(0, 160),
    }));
  } else
    params = schemaFor(command)
      .filter((p) => !generated(p))
      .map((p) => (fromRegion(p) ? { ...p, source: p.source ?? 'region' } : p));
  const selection = params.filter((p) =>
    (p.name + ' ' + (p.help || '')).toLowerCase().includes(query.toLowerCase()),
  );
  return {
    ...info,
    ...(ext
      ? {
          executable: true,
          method: ext.method,
          style: ext.style,
          operation: ext.operation,
          ram_effects: ext.ram,
          ...endpointInfo(info.product, info.version),
          generated_fields: ext.parameters.filter(generated).map((p) => p.name),
          offline_verified_region: ext.sample_region,
          preflight: 'call_aliyun_openapi',
        }
      : {}),
    ...(info.mode === 'read' && (ext || Object.hasOwn(expanded.schemas, command))
      ? { default_view: 'summary', data_requires: 'fields (scalar)' }
      : {}),
    ...(info.product === 'resourcecenter' ? { regions: ['cn-shanghai', 'ap-southeast-1'] } : {}),
    required: params.filter((p) => p.required && !fromRegion(p)).map((p) => p.name),
    parameters: page(selection, offset, limit),
    ...(rule
      ? {
          change: { ...rule, risk: rule.risk ?? 'metadata', require_at_least_one: rule.fields },
          tool: 'preview_aliyun_change',
        }
      : info.mode === 'read'
        ? { tool: 'read_aliyun_command' }
        : ext?.mode === 'write'
          ? { tool: 'preview_aliyun_change', confirmation: true }
          : { tool: null, executable: false }),
  };
}

export function validText(v) {
  return (
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= 3000 &&
    !/[\u0000-\u001f\u007f]/.test(v) &&
    !/^\s*(?:@|-|file:|https?:|acs:|~\/|\/|\.\.?\/)/i.test(v) &&
    !/(?:LTAI\w{10,}|STS\.\w{8,}|Bearer\s+\S+|(?:secret|password|access[_-]?key|authorization|token|cookie)\s*[:=])/i.test(
      v,
    )
  );
}
function validateField(p, v) {
  const bad = '参数值不符合类型或范围。请检查 ' + p.name;
  const ok = (b) => check(b, 'INVALID_PARAMETER', bad);
  if (p.type === 'int') ok(Number.isSafeInteger(v));
  else if (p.type === 'float') ok(Number.isFinite(v));
  else if (p.type === 'bool') ok(typeof v === 'boolean');
  else ok(p.type === 'string' && validText(v));
  if (p.location === 'host') ok(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(v));
  if (p.location === 'path') ok(/^[A-Za-z0-9][\w-]{0,126}$/.test(v));
  if (/^(\w*pagesize|maxresults|limit|size|pagesize|page_size|length)$/i.test(p.name))
    ok(/^\d{1,3}$/.test(String(v)) && +v >= 1 && +v <= 100);
  if (/^(page(number|num)?|page_number|page_no|pagenumber|pagenum)$/i.test(p.name))
    ok(/^\d{1,6}$/.test(String(v)) && +v >= 1);
  if (p.name === 'offset') ok(v >= 0 && v <= 1000000);
  const c = p.constraints || {};
  if (Array.isArray(c.enum) && c.enum.length) ok(c.enum.map(String).includes(String(v)));
  if (typeof v === 'number') {
    if (c.minimum != null) ok(v >= +c.minimum);
    if (c.maximum != null) ok(v <= +c.maximum);
  }
  return String(v);
}
function addField(argv, p, v) {
  if (p.type !== 'array') {
    argv.push('--' + p.name, validateField(p, v));
    return;
  }
  check(
    Array.isArray(v) && v.length > 0 && v.length <= 20,
    'INVALID_ARRAY',
    '数组支持 1 至 20 个元素。',
  );
  v.forEach((value, i) => {
    const flag = '--' + p.name + '.' + (i + 1);
    if (p.name === 'Tag' || p.name === 'Filter' || p.name === 'TagFilter') {
      check(
        value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0,
        'INVALID_ARRAY',
      );
      for (const [k, val] of Object.entries(value)) {
        check(['Key', 'Value', 'key', 'value'].includes(k) && validText(val), 'INVALID_ARRAY');
        argv.push(flag + '.' + k, val);
      }
    } else {
      check(validText(value), 'INVALID_ARRAY');
      argv.push(flag, value);
    }
  });
}
export function compile(command, parameters, region) {
  if (native[command]) return nativeArgs(native[command], parameters, region);
  const fields = schemaFor(command);
  const provided = Object.entries(parameters);
  const policy = writes.get(command) ?? lifecycle.get(command);
  check(provided.length <= 50, 'TOO_MANY_FIELDS');
  const fieldMap = new Map(fields.map((p) => [p.name, p]));
  for (const [k] of provided)
    check(
      fieldMap.has(k) && !regionKeys.has(k),
      'UNKNOWN_PARAMETER',
      '包含不支持的字段。地域用外层 region，其他字段以 describe 为准。',
    );
  const argv = [];
  for (const p of fields) {
    if (regionKeys.has(p.name)) {
      argv.push('--' + p.name, region);
      continue;
    }
    if (!Object.hasOwn(parameters, p.name)) {
      check(!p.required, 'MISSING_PARAMETER', '缺少必填参数 ' + p.name);
      continue;
    }
    addField(argv, p, parameters[p.name]);
  }
  if (command === 'sls GetHistograms') {
    const { from, to, query = '*' } = parameters;
    check(
      from >= 0 && to > from && to - from <= 86400 && !query.includes('|') && query.length <= 800,
      'INVALID_WINDOW',
      '日志统计只接收最多一天的秒级时间窗和检索条件。',
    );
  }
  if (policy) {
    check(
      /^[A-Za-z0-9][A-Za-z0-9_-]{1,126}$/.test(parameters[policy.id]),
      'INVALID_TARGET',
      '只允许单个精确资源 ID。',
    );
    check(
      !policy.fields || policy.fields.some((k) => Object.hasOwn(parameters, k)),
      'NO_CHANGE',
      '请指定要修改的名称、描述或备注。',
    );
    for (const k of policy.fields || [])
      if (Object.hasOwn(parameters, k))
        check(
          parameters[k].trim() === parameters[k] &&
            parameters[k].length <= 128 &&
            !/[<>{}]/.test(parameters[k]),
          'INVALID_VALUE',
        );
  }
  return argv;
}
