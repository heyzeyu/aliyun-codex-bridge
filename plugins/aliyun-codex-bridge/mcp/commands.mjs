// One registry for the local CLI, MCP discovery and the bundled command reference.
import { tools } from './tools.mjs';
import { check } from './problem.mjs';
import { custom } from './policy.mjs';
import { page } from './catalog.mjs';

export const aliases = {
  profiles: 'list_aliyun_profiles',
  status: 'get_aliyun_status',
  access: 'check_aliyun_access',
  login: 'connect_aliyun',
  'login-status': 'get_aliyun_connection',
  'login-cancel': 'cancel_aliyun_connection',
  inspect: 'inspect_aliyun_cli',
  search: 'discover_aliyun_commands',
  describe: 'describe_aliyun_command',
  read: 'read_aliyun_command',
  openapi: 'call_aliyun_openapi',
  preview: 'preview_aliyun_change',
  apply: 'write_aliyun_command',
  terminal: 'prepare_aliyun_terminal',
  dms: 'browse_aliyun_dms',
  sql: 'query_aliyun_dms',
  order: 'get_aliyun_dms_order',
  'permission-preview': 'preview_aliyun_dms_permission',
  'order-preview': 'preview_aliyun_dms_order',
  logs: 'query_aliyun_logs',
  oss: 'browse_aliyun_oss',
  'oss-preview': 'preview_aliyun_oss_transfer',
  'oss-batch-preview': 'preview_aliyun_oss_batch',
  redis: 'read_aliyun_redis',
  'redis-preview': 'preview_aliyun_redis_change',
  ack: 'read_aliyun_ack',
  'ack-preview': 'preview_aliyun_ack_change',
};
export const prefix = 'node scripts/cli.mjs';
const persistent = new Set(['login', 'login-status', 'login-cancel', 'apply']);
const registry = Object.entries(aliases).map(([alias, tool]) => {
  const spec = tools.find((t) => t.name === tool);
  check(spec, 'MISSING_TOOL');
  const { required, properties } = spec.inputSchema;
  return {
    alias,
    tool,
    description: spec.description,
    session_only: persistent.has(alias),
    required,
    optional: Object.keys(properties).filter((k) => !required.includes(k)),
    help: prefix + ' help ' + alias,
  };
});
check(new Set(registry.map((x) => x.tool)).size === tools.length, 'MISSING_ALIAS');
export function lookup(name) {
  const entry = registry.find((x) => x.alias === name || x.tool === name);
  check(entry, 'UNKNOWN_TOOL', '命令不存在。请用 tools 查看指令集。');
  return entry;
}
export function commandHelp(name) {
  const entry = lookup(name);
  return { ...entry, input_schema: tools.find((t) => t.name === entry.tool).inputSchema };
}
export function listCommands({ query = '', offset = 0, limit = 80 } = {}) {
  const words = query.toLowerCase().trim().split(/\s+/);
  const filtered = registry.filter((r) =>
    words.every((w) =>
      [r.alias, r.tool, r.description, ...r.required, ...r.optional].join(' ').toLowerCase().includes(w),
    ),
  );
  return {
    kind: 'tools',
    usage: prefix + ' help <短命令>',
    manual: prefix + ' manual',
    ...page(filtered, offset, limit),
  };
}
export function commandHint(d) {
  const inspect = prefix + ' describe ' + d.command;
  const conditional = !!d.conditional_preflight;
  const tool = conditional
    ? aliases.openapi
    : d.local_check === 'external_header' || d.local_check === 'cli_conflict'
      ? null
      : d.tool;
  if (!tool) return { inspect };
  const { alias, help, required } = lookup(tool);
  const extra = custom[d.command];
  const args = extra
    ? ['dms', 'order-preview'].includes(alias)
      ? ' --kind ' + extra[1]
      : ''
    : ' ' + d.command;
  const remaining = required.filter((k) => k !== 'command' && !(k === 'kind' && args));
  if (d.required?.length && ['read', 'openapi'].includes(alias)) remaining.push('parameters');
  if (alias === 'dms' && extra) {
    const key = {
      databases: 'instance_id',
      tables: 'database_id',
      logic_tables: 'database_id',
      columns: 'table_id',
      indexes: 'table_id',
    }[extra[1]];
    if (key) remaining.push(key);
  }
  return {
    inspect,
    alias,
    help,
    usage: prefix + ' ' + alias + args,
    required_options: remaining.map((k) => '--' + k.replaceAll('_', '-')),
    ...(conditional ? { preflight_required: true } : {}),
  };
}
