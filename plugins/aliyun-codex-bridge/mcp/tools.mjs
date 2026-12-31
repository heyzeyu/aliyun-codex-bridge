import { check } from './catalog.mjs';
import { probes } from './policy.mjs';
const str = (maxLength = 90, description) => ({ type: 'string', minLength: 1, maxLength, description });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const choice = (...values) => ({ ...str(80), enum: values });
const bool = { type: 'boolean' };
const profile = { ...str(63, '本机 OAuth 配置名称。'), pattern: '^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$' };
const region = {
  ...str(64, '地域，例如 cn-hangzhou。'),
  pattern: '^[a-z][a-z0-9]{1,14}(-[a-z0-9]{1,24}){1,4}$',
};
const scope = { profile, region };
const id = { ...str(36), pattern: '^[0-9a-f-]{36}$' };
const resourceId = { ...str(16, 'DMS 数字 ID，作为字符串传入。'), pattern: '^[1-9][0-9]{0,15}$' };
const env = { ...str(20, 'DMS EnvType 原值，例如 test。'), pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$' };
const target = { instance_id: resourceId, database_id: resourceId, env };
const objectFields = { bucket: str(63), key: str(512), version_id: str(512) };
const fieldList = {
  type: 'array',
  items: { ...str(90), pattern: '^[A-Za-z_][A-Za-z0-9_.-]*$' },
  minItems: 1,
  maxItems: 24,
};
const cluster = {
  cluster_id: { ...str(100), pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]+$' },
  context: str(128),
  namespace: str(63),
  name: str(126),
  container: str(63),
};
const redis = { instance_id: str(74), db: integer(0, 255), key: str(256) };
const command = str(150, 'discover 返回的完整命令，如 ecs DescribeInstances。');
const paging = { query: str(100), offset: integer(0, 100000), limit: integer(1, 80) };
const parameters = {
  type: 'object',
  additionalProperties: true,
  description:
    '按 describe 的 required 和 parameters 填业务字段，数组对象参考 members。地域用外层 region。禁止传入 generated_fields、认证头或凭证。',
};
function tool(name, description, properties = {}, required = [], effect = 'read', local = false) {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: {
      readOnlyHint: effect === 'read',
      destructiveHint: effect === 'change',
      idempotentHint: effect === 'read',
      openWorldHint: !local,
    },
  };
}
export const tools = [
  tool(
    'inspect_aliyun_cli',
    '离线检查已安装版本和目录差异，传 product 可查看新增、移除及弃用变化，不修改 CLI。',
    { product: str(50), offset: integer(0, 100000), limit: integer(1, 80) },
    [],
    'read',
    true,
  ),
  tool(
    'get_aliyun_status',
    '检查本地 CLI 和目录。verify=true 才用 STS 验证本机 OAuth 身份，返回脱敏标识。',
    { ...scope, verify: bool },
  ),
  tool(
    'list_aliyun_profiles',
    '列出本机配置名称、站点、地域和 OAuth 状态，隐藏凭证。',
    {},
    [],
    'read',
    true,
  ),
  tool(
    'connect_aliyun',
    '复用登录并验证。新建或明确要求 reauthorize 时启动官方浏览器 OAuth，保存并激活指定配置。',
    { ...scope, site: choice('CN', 'INTL'), reauthorize: bool },
    ['profile', 'site', 'region'],
    'login',
  ),
  tool(
    'get_aliyun_connection',
    '按会话 ID 检查浏览器授权进度。',
    { session_id: id },
    ['session_id'],
    'read',
    true,
  ),
  tool(
    'cancel_aliyun_connection',
    '取消本次指定的浏览器授权流程，保留所有已保存配置。',
    { session_id: id },
    ['session_id'],
    'login',
    true,
  ),
  tool(
    'discover_aliyun_commands',
    '按产品、API 名或关键词检索。kind=tools 列出插件短命令与 MCP 工具、参数、帮助的对应关系。execution 可选 read 读取、confirm 确认提交、local 本机本人处理。availability 的 verified 仅表示样例通过离线预演。',
    {
      kind: choice('products', 'commands', 'extensions', 'tools'),
      product: str(50),
      mode: choice('read', 'write', 'catalog'),
      route: choice('bridge', 'workflow', 'native', 'terminal', 'reference'),
      execution: choice('read', 'confirm', 'local'),
      availability: choice('verified', 'conditional', 'manual_review', 'reference'),
      ...paging,
    },
    [],
    'read',
    true,
  ),
  tool(
    'describe_aliyun_command',
    '查看业务字段、必填项和写后校验接口。command_line 提供插件终端入口，所需参数见对应 help。目录说明不代表 RAM 授权。',
    { command, detail: choice('schema', 'help'), ...paging },
    ['command'],
    'read',
    true,
  ),
  tool(
    'check_aliyun_access',
    '每个指定产品只查一个只读接口的最小分页，返回计数、拒绝或未验证。不会探测写权限。',
    {
      ...scope,
      products: { type: 'array', items: choice(...Object.keys(probes)), minItems: 1, maxItems: 8 },
    },
    ['products'],
  ),
  tool(
    'read_aliyun_command',
    '读取一页。扩展接口默认仅摘要，取值需传 fields 指定标量字段。原生分页用 PageNumber 等，返回 next_cursor 时仅传 cursor。',
    {
      ...scope,
      command,
      parameters,
      cursor: id,
      view: choice('summary', 'data'),
      fields: {
        type: 'array',
        items: { ...str(80), pattern: '^[a-zA-Z][a-zA-Z0-9_]*$' },
        minItems: 1,
        maxItems: 24,
      },
    },
  ),
  tool(
    'browse_aliyun_dms',
    '当前租户实例、物理或逻辑库、表、列、索引、本人权限和工单。env 用于 instances 或 permissions，databases 仅按 instance_id 和 search 筛选，tables 传 database_id，columns 与 indexes 传 table_id。order_role=AS_HANDLER 和 order_type=ALL 查待办。',
    {
      ...scope,
      kind: choice(
        'tenant',
        'instances',
        'databases',
        'tables',
        'columns',
        'indexes',
        'orders',
        'logic_databases',
        'logic_tables',
        'permissions',
      ),
      logic: bool,
      permission_type: choice('INSTANCE', 'DATABASE', 'TABLE'),
      order_type: { ...str(48), pattern: '^[A-Za-z0-9_]+$' },
      order_role: choice('AS_COMMITTER', 'AS_HANDLER', 'AS_OWNER', 'AS_Related'),
      ...target,
      table_id: resourceId,
      search: str(100),
      page: integer(1, 10000),
      page_size: integer(1, 100),
      status: choice('RUNNING', 'ALL'),
    },
    ['kind'],
  ),
  tool(
    'query_aliyun_dms',
    '单条只读 SELECT，支持同库 JOIN、子查询、CTE 和 offset。默认 20 行，最多 1000。物理库传 instance_id，逻辑库传 logic=true。',
    {
      ...scope,
      ...target,
      database: { ...str(100), pattern: '^[A-Za-z0-9_][A-Za-z0-9_-]*$' },
      sql: str(10000),
      logic: bool,
      offset: integer(0, 1000000),
      limit: integer(1, 1000),
    },
    ['database_id', 'env', 'sql'],
  ),
  tool(
    'get_aliyun_dms_order',
    '核对 DMS 工单、当前处理人、审批节点和实际操作人。',
    { ...scope, order_id: resourceId },
    ['order_id'],
  ),
  tool(
    'preview_aliyun_dms_permission',
    '预览本人单库或整实例的单项权限申请。默认 QUERY，只有明确授权时选择 EXPORT 或 CHANGE。单库还须 database_id。',
    {
      ...scope,
      ...target,
      level: choice('instance', 'database'),
      days: integer(1, 365),
      permission: choice('QUERY', 'EXPORT', 'CHANGE'),
      reason: str(250),
    },
    ['profile', 'region', 'level', 'instance_id', 'env', 'days', 'reason'],
  ),
  tool(
    'preview_aliyun_dms_order',
    '预览单库导出、变更或审核工单，或核对当前处理人的审批。变更仅提单，指定提交者手动执行。',
    {
      ...scope,
      ...target,
      kind: choice('export', 'change', 'review', 'approval'),
      reason: str(250),
      classify: str(80),
      sql: str(10000),
      rollback_sql: str(1024),
      rows: integer(1, 10000),
      project: str(120),
      attachments: { type: 'array', items: str(255), minItems: 1, maxItems: 10 },
      order_id: resourceId,
      decision: choice('AGREE', 'REJECT'),
    },
    ['profile', 'region', 'kind', 'reason'],
  ),
  tool(
    'query_aliyun_logs',
    '指定 SLS 项目和日志库，以秒级时间窗检索。正文必须指定 fields。分析用 sql 传 SELECT，不带管道或 FROM。最大 7 天、1000 行。分析 SQL 翻页用 sql_offset。',
    {
      ...scope,
      project: str(63),
      logstore: str(63),
      from: integer(1, 9999999999),
      to: integer(1, 9999999999),
      search: str(800),
      sql: str(8000),
      sql_offset: integer(0, 1000000),
      fields: fieldList,
      offset: integer(0, 1000000),
      limit: integer(1, 1000),
    },
    ['project', 'logstore', 'from', 'to'],
  ),
  tool(
    'read_aliyun_redis',
    'TLS 连接已配置的 Redis 实例，限精确业务 Key。需本机私有 Redis 认证与可达网络。',
    {
      ...scope,
      ...redis,
      operation: choice(
        'GET',
        'TYPE',
        'EXISTS',
        'TTL',
        'PTTL',
        'STRLEN',
        'HGET',
        'HLEN',
        'LLEN',
        'SCARD',
        'ZCARD',
      ),
      field: str(128),
    },
    ['profile', 'region', 'instance_id', 'key', 'operation'],
  ),
  tool(
    'preview_aliyun_redis_change',
    '单个普通字符串 SET（必须设过期时间）或 DEL。核对现有值变化，提交时检查并发更新。',
    {
      ...scope,
      ...redis,
      operation: choice('SET', 'DEL'),
      ttl_seconds: integer(1, 31536000),
      value: str(4096),
    },
    ['profile', 'region', 'instance_id', 'key', 'operation'],
  ),
  tool(
    'read_aliyun_ack',
    '匹配本地 kubectl 上下文与云上 ACK 集群地址后读取命名空间工作负载或指定 Pod 与容器的日志。',
    {
      ...scope,
      ...cluster,
      kind: choice('deployments', 'pods', 'statefulsets', 'daemonsets', 'jobs', 'services', 'logs'),
      offset: integer(0, 1000000),
      limit: integer(1, 100),
    },
    ['profile', 'region', 'cluster_id', 'context', 'namespace', 'kind'],
  ),
  tool(
    'preview_aliyun_ack_change',
    '预览一个 Deployment 扩缩容、重启或指定容器的阿里云仓库镜像升级。',
    {
      ...scope,
      ...cluster,
      operation: choice('scale', 'image', 'restart'),
      image: str(512),
      replicas: integer(0, 1000),
    },
    ['profile', 'region', 'cluster_id', 'namespace', 'context', 'name', 'operation'],
  ),
  tool(
    'prepare_aliyun_terminal',
    '准备本机人工操作，先看 local_check 和 local_guidance。私密输入和回执仅留在本人终端。external_header 和 cli_conflict 只显示帮助。',
    { ...scope, command, extension: str(64) },
    ['profile', 'region'],
    'read',
    true,
  ),
  tool(
    'preview_aliyun_oss_batch',
    '批量上传或下载，files 为明确的 key、filename 清单，或 folder 配合以 / 结尾的 prefix 做单向增量同步。预览后锁定最多 20 个文件，不覆盖或删除。',
    {
      ...scope,
      bucket: str(63),
      operation: choice('upload', 'download'),
      folder: str(120),
      prefix: str(512),
      files: { type: 'array', items: parameters, minItems: 1, maxItems: 20 },
    },
    ['profile', 'region', 'operation', 'bucket'],
  ),
  tool(
    'browse_aliyun_oss',
    '用本机官方 ossutil 列举存储桶、对象或读取元数据。objects 可传 prefix 和 start_after。head 指明 bucket 和 key。',
    {
      ...scope,
      ...objectFields,
      kind: choice('buckets', 'objects', 'head'),
      prefix: str(512),
      start_after: str(512),
      limit: integer(1, 100),
    },
    ['kind'],
  ),
  tool(
    'preview_aliyun_oss_transfer',
    '预览 OSS 单文件传输，最多 512 MiB。默认拒绝覆盖，版本控制桶传 replace_version 替换指定现有版本。delete_version 仅删除指定版本。',
    {
      ...scope,
      ...objectFields,
      operation: choice('upload', 'download', 'delete_version'),
      filename: str(160),
      replace_version: str(512),
    },
    ['profile', 'region', 'bucket', 'key', 'operation'],
  ),
  tool(
    'preview_aliyun_change',
    '预演通用请求。高风险操作核对身份、目标和费用风险。可选 read_back 包含同产品 command、parameters 和 fields。预览五分钟有效。',
    { ...scope, command, parameters, read_back: parameters, result_fields: fieldList },
    ['profile', 'region', 'command', 'parameters'],
    'read',
  ),
  tool(
    'call_aliyun_openapi',
    '按官方完整命令和结构化参数预演。dry_run 默认 true。仅已判定的读取支持 dry_run=false。写入只返回预览，随后按确认流程提交。禁止原始路径、凭据和全局参数。',
    {
      ...scope,
      command,
      parameters,
      fields: fieldList,
      view: choice('data', 'summary'),
      dry_run: bool,
      read_back: parameters,
      result_fields: fieldList,
    },
    ['profile', 'region', 'command'],
  ),
  tool(
    'write_aliyun_command',
    '仅在用户已明确授权同一预览的目标及内容时提交。对于 high、permission、file 必须传相同 acknowledge_risk。结果未知禁止重放。',
    {
      preview_id: id,
      acknowledge_risk: choice('high', 'permission', 'file'),
      confirmed: { type: 'boolean', enum: [true] },
    },
    ['preview_id', 'confirmed'],
    'change',
  ),
];
function assertType(x, s, field = 'arguments') {
  function valid(ok) {
    if (ok) return;
    const expected = s.enum?.join(' / ') ?? (s.type === 'integer' ? s.minimum + '…' + s.maximum :
      s.type === 'array' ? s.minItems + '…' + s.maxItems + ' 项' :
      s.type === 'string' ? '非空字符串，最长 ' + s.maxLength + '，并符合声明的格式' : s.type);
    check(false, 'INVALID_ARGUMENT', field + ' 应为 ' + expected + '。', { source: 'local', field, expected });
  }
  if (s.type === 'object')
    valid(
      x !== null &&
        typeof x === 'object' &&
        !Array.isArray(x) &&
        Object.getPrototypeOf(x) === Object.prototype,
    );
  else if (s.type === 'array') {
    valid(Array.isArray(x) && x.length >= s.minItems && x.length <= s.maxItems);
    x.forEach((item, i) => assertType(item, s.items, field + '[' + i + ']'));
  } else if (s.type === 'integer') valid(Number.isSafeInteger(x) && x >= s.minimum && x <= s.maximum);
  else if (s.type === 'string')
    valid(
      typeof x === 'string' &&
        x.length > 0 &&
        x.length <= s.maxLength &&
        (!s.pattern || new RegExp(s.pattern).test(x)),
    );
  else valid(typeof x === s.type);
  if (s.enum) valid(s.enum.includes(x));
}
export function validate(name, args) {
  const spec = tools.find((t) => t.name === name)?.inputSchema;
  check(spec, 'UNKNOWN_TOOL', '工具不存在。');
  assertType(args, spec);
  check(JSON.stringify(args).length <= 30000, 'INPUT_LIMIT', '输入过长。');
  for (const key of spec.required) check(Object.hasOwn(args, key), 'REQUIRED', '缺少 ' + key);
  for (const [k, v] of Object.entries(args)) {
    check(Object.hasOwn(spec.properties, k), 'UNKNOWN_ARGUMENT', '只接受工具声明的参数。');
    assertType(v, spec.properties[k], k);
  }
  if (name === 'discover_aliyun_commands' && args.kind && args.kind !== 'commands')
    check(
      !args.mode && !args.product && !args.route && !args.execution && !args.availability,
      'INVALID_FILTER',
      '产品、执行方式等筛选仅用于 commands。搜索产品、扩展或工具请用 query。',
      { source: 'local', kind: args.kind, allowed: ['query', 'offset', 'limit'] },
    );
  if (name === 'browse_aliyun_dms') {
    const only = {
      tenant: [],
      instances: ['search', 'env'],
      databases: ['instance_id', 'search'],
      tables: ['database_id', 'search'],
      columns: ['table_id', 'logic'],
      indexes: ['table_id', 'logic'],
      orders: ['status', 'order_type', 'order_role'],
      logic_databases: [],
      logic_tables: ['database_id', 'search'],
      permissions: ['permission_type', 'env', 'logic', 'search'],
    };
    check(
      Object.keys(args).every((k) =>
        ['kind', 'profile', 'region', 'page', 'page_size', ...only[args.kind]].includes(k),
      ),
      'INVALID_FILTER',
      'DMS ' + args.kind + ' 可用筛选项为 ' + (only[args.kind].join('、') || '无') + '。按环境筛选实例后，再用 instance_id 查询数据库。',
      { source: 'local', kind: args.kind, allowed: only[args.kind] },
    );
  }
  if (name === 'browse_aliyun_oss') {
    const only = {
      buckets: ['limit', 'prefix', 'start_after'],
      objects: ['bucket', 'limit', 'prefix', 'start_after'],
      head: ['bucket', 'key', 'version_id'],
    };
    check(
      Object.keys(args).every((k) => ['kind', 'profile', 'region', ...only[args.kind]].includes(k)),
      'INVALID_FILTER',
      'OSS ' + args.kind + ' 可用参数为 ' + only[args.kind].join('、') + '。',
      { source: 'local', kind: args.kind, allowed: only[args.kind] },
    );
  }
  if (name === 'read_aliyun_command')
    check(!!args.command !== !!args.cursor, 'REQUIRED', '必须提供 command 或 cursor 其中一项。');
}
