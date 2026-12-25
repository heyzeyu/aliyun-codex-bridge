import { check, Problem, validText } from './catalog.mjs';
import { clean } from './results.mjs';
import { boundedSelect } from './query.mjs';
import { cliProblem } from './runtime.mjs';
const yes = (v) => v === true || v === 'true';
function id(v) {
  check(
    /^[1-9][0-9]{0,15}$/.test(String(v)) && Number.isSafeInteger(Number(v)),
    'BAD_DMS_ID',
    '请使用 DMS 返回的数字 ID。',
  );
  return String(v);
}
function array(v, key) {
  if (v == null) return [];
  if (Array.isArray(v)) return v;
  if (key && Array.isArray(v[key])) return v[key];
  if (typeof v === 'object' && Object.keys(v).length === 1 && Array.isArray(Object.values(v)[0]))
    return Object.values(v)[0];
  throw new Problem('BAD_DMS_RESULT', 'DMS 没有返回预期的列表。');
}
function pick(obj, fields) {
  return clean(
    Object.fromEntries(
      fields
        .split(' ')
        .filter((k) => Object.hasOwn(obj, k))
        .map((k) => [k, k.endsWith('Id') ? String(obj[k]) : obj[k]]),
    ),
  );
}
const lists = {
  logic_databases: [
    'ListLogicDatabases',
    'LogicDatabaseList',
    'LogicDatabase',
    'DatabaseId SchemaName EnvType DbType Logic Alias',
  ],
  logic_tables: [
    'ListLogicTables',
    'LogicTableList',
    'LogicTable',
    'TableId TableName TableType DatabaseId TableSchemaName',
  ],
  permissions: [
    'ListUserPermissions',
    'UserPermissions',
    'UserPermission',
    'Alias InstanceId SchemaName DbId TableName EnvType PermDetails Logic',
  ],
  instances: [
    'ListInstances',
    'InstanceList',
    'Instance',
    'InstanceId InstanceAlias InstanceType EnvType State SellTrust InstanceSource',
  ],
  databases: [
    'ListDatabases',
    'DatabaseList',
    'Database',
    'DatabaseId SchemaName CatalogName InstanceId DbType State EnvType',
  ],
  tables: [
    'ListTables',
    'TableList',
    'Table',
    'TableId TableName TableType DatabaseId TableSchemaName Engine NumRows',
  ],
  columns: [
    'ListColumns',
    'ColumnList',
    'Column',
    'ColumnId ColumnName ColumnType Nullable Sensitive SecurityLevel AutoIncrement DataLength',
  ],
  indexes: [
    'ListIndexes',
    'IndexList',
    'Index',
    'IndexId IndexName IndexType ColumnName ColumnList IndexColumnList Unique NonUnique',
  ],
  orders: [
    'ListOrders',
    'Orders',
    'Order',
    'OrderId PluginType StatusCode StatusDesc CreateTime LastModifyTime',
  ],
};
const formatArgs = (object) =>
  Object.entries(object)
    .filter(([, value]) => value != null)
    .flatMap(([name, value]) => ['--' + name, String(value)]);
const component = 'dms-enterprise ';
function projectRows(rows, limit) {
  return rows.slice(0, limit).map((r) => {
    if (typeof r === 'string') {
      try {
        r = JSON.parse(r);
      } catch {
        throw new Problem('BAD_DMS_RESULT', '无法识别结果行。');
      }
    }
    check(r && typeof r === 'object' && !Array.isArray(r), 'BAD_DMS_RESULT');
    return clean(r);
  });
}
export class Dms {
  constructor(cli, scope) {
    this.cli = cli;
    this.scope = scope;
  }
  async request(action, params = {}, write = false) {
    const result = await this.cli.request(
      this.scope,
      component + action,
      formatArgs({ ...params, Tid: this.tid }),
      write,
    );
    check(yes(result?.Success), 'BAD_DMS_RESULT', 'DMS 未确认本次请求成功。');
    return result;
  }
  async connect() {
    const { Tenant } = await this.request('GetUserActiveTenant');
    check(Tenant?.Status === 'ACTIVE', 'NO_ACTIVE_TENANT', '请在 DMS 激活当前租户。');
    this.tid = id(Tenant.Tid);
    return this;
  }
  async page(kind, params = {}, page = 1, size = 50) {
    const [name, container, key] = lists[kind];
    const paged = !['columns', 'indexes'].includes(kind);
    const data = await this.request(name, {
      ...params,
      ...(paged ? { PageNumber: page, PageSize: size } : {}),
    });
    const all = array(data[container], key);
    const total = paged && data.TotalCount != null ? Number(data.TotalCount) : paged ? null : all.length;
    check(
      (total === null || (Number.isSafeInteger(total) && total >= 0)) &&
        (data[container] != null || total === 0 || (total !== null && (page - 1) * size >= total)),
      'BAD_DMS_RESULT',
    );
    const rows = paged ? all : all.slice((page - 1) * size, page * size);
    check(
      rows.length <= size && (!paged || total === null || page * size >= total || rows.length === size),
      'INCOMPLETE_DMS_PAGE',
      'DMS 分页不完整，请缩小范围。',
    );
    return {
      total,
      page,
      page_size: size,
      has_more: total === null ? rows.length === size : page * size < total,
      rows,
    };
  }
  async browse(a) {
    const { kind, instance_id, database_id, table_id, env, search } = a;
    if (kind === 'tenant') return { ...this.scope, tenant_id: this.tid, active: true };
    const params = {};
    if (search)
      check(
        validText(search) &&
          clean(search) === search &&
          ['instances', 'databases', 'tables', 'logic_tables', 'permissions'].includes(kind),
        'INVALID_SEARCH',
      );
    if (kind === 'instances')
      Object.assign(params, { InstanceState: 'NORMAL', EnvType: env, SearchKey: search });
    if (kind === 'databases') Object.assign(params, { InstanceId: id(instance_id), SearchKey: search });
    if (kind === 'permissions')
      Object.assign(params, {
        UserId: await this.self(),
        PermType: a.permission_type ?? 'DATABASE',
        Logic: a.logic ?? false,
        EnvType: env,
        SearchKey: search,
      });
    if (kind === 'tables' || kind === 'logic_tables')
      Object.assign(params, { DatabaseId: id(database_id), SearchName: search });
    if (kind === 'columns' || kind === 'indexes')
      Object.assign(params, { TableId: id(table_id), Logic: a.logic ?? false });
    if (kind === 'orders')
      Object.assign(params, {
        OrderResultType: a.order_role ?? 'AS_COMMITTER',
        OrderStatus: a.status || 'ALL',
        PluginType: a.order_type === 'ALL' ? undefined : (a.order_type ?? 'PERM_APPLY'),
      });
    const page = await this.page(kind, params, a.page, a.page_size);
    if (kind === 'instances')
      check(
        page.rows.every((x) => x.State === 'NORMAL' && (!env || x.EnvType === env)),
        'TARGET_MISMATCH',
      );
    if (kind === 'databases')
      check(
        page.rows.every((x) => String(x.InstanceId) === instance_id),
        'TARGET_MISMATCH',
      );
    if (kind === 'tables')
      check(
        page.rows.every((x) => String(x.DatabaseId) === database_id),
        'TARGET_MISMATCH',
      );
    return { ...this.scope, kind, ...page, rows: page.rows.map((x) => pick(x, lists[kind][3])) };
  }
  async *all(kind, params) {
    const seen = new Set();
    for (let page = 1; page <= 20; page++) {
      const r = await this.page(kind, params, page, 100);
      for (const row of r.rows) {
        const key = id(row[lists[kind][3].split(' ')[0]]);
        check(!seen.has(key), 'DUPLICATE_PAGE', 'DMS 分页发生重复。');
        seen.add(key);
        yield row;
      }
      if (!r.has_more) {
        check(r.total === null || seen.size === r.total, 'INCOMPLETE_DMS_PAGE');
        return;
      }
    }
    throw new Problem('INCOMPLETE_DMS_PAGE', '分页超过上限，请缩小范围。');
  }
  async target(a) {
    let instance, db;
    for await (const row of this.all('instances', { EnvType: a.env, InstanceState: 'NORMAL' })) {
      if (String(row.InstanceId) === a.instance_id) {
        instance = row;
        break;
      }
    }
    check(
      instance && instance.EnvType === a.env && instance.State === 'NORMAL' && yes(instance.SellTrust),
      'TARGET_MISMATCH',
      '实例、环境或安全托管状态不匹配。',
    );
    if (a.database_id) {
      for await (const row of this.all('databases', {
        InstanceId: a.instance_id,
        SearchKey: a.database,
      })) {
        if (String(row.DatabaseId) === a.database_id) {
          db = row;
          break;
        }
      }
      check(
        db &&
          db.State === 'NORMAL' &&
          String(db.InstanceId) === a.instance_id &&
          db.EnvType === a.env &&
          (!a.database || db.SchemaName === a.database),
        'TARGET_MISMATCH',
        '数据库与实例或环境不一致。',
      );
    }
    return {
      instance_id: id(instance.InstanceId),
      instance: clean(instance.InstanceAlias),
      env: instance.EnvType,
      engine: db?.DbType || instance.InstanceType,
      ...(db ? { database_id: id(db.DatabaseId), database: clean(db.SchemaName) } : {}),
    };
  }
  async query(a) {
    const { sql, limit } = boundedSelect(a.sql, a.limit, false, a.offset ?? 0);
    let target;
    if (a.logic) {
      check(!a.instance_id, 'INVALID_SCOPE', '逻辑库不接收物理实例 ID。');
      const { LogicDatabase: db } = await this.request('GetLogicDatabase', { DbId: id(a.database_id) });
      check(
        db &&
          yes(db.Logic) &&
          id(db.DatabaseId) === a.database_id &&
          db.EnvType === a.env &&
          (!a.database || db.SchemaName === a.database),
        'TARGET_MISMATCH',
      );
      target = {
        database_id: id(db.DatabaseId),
        database: clean(db.SchemaName),
        env: a.env,
        engine: db.DbType,
        logic: true,
      };
    } else {
      check(!!a.instance_id, 'MISSING_PARAMETER', '物理库需要 instance_id');
      target = await this.target(a);
    }
    check(
      /^(?:mysql|polardb|polardb_mysql|mariadb|postgresql|postgres|polardb_pg|pg|greenplum|analyticdb_mysql|clickhouse)$/i.test(
        target.engine,
      ),
      'UNSUPPORTED_ENGINE',
      '当前引擎不支持此受限 SELECT，请核对数据库类型。',
    );
    const data = await this.request('ExecuteScript', {
      DbId: target.database_id,
      Logic: a.logic ?? false,
      Script: sql,
    }).catch((e) => {
      if (['NOT_FOUND', 'REGION_UNSUPPORTED'].includes(e.code))
        throw new Problem(
          'DMS_QUERY_UNAVAILABLE',
          '未确认数据服务或目标可用，请核对 DMS 环境和数据服务迁移状态。不能据此判断业务表为空。',
        );
      throw e;
    });
    const results = array(data.Results, 'Result');
    check(results.length === 1, 'BAD_DMS_RESULT');
    const r = results[0];
    if (!yes(r.Success)) throw cliProblem(String(r.Message || ''));
    const rows = array(r.Rows, 'Row');
    check(
      (r.Rows != null || Number(r.RowCount) === 0) &&
        (r.RowCount == null || Number(r.RowCount) === rows.length),
      'INCOMPLETE_SQL_RESULT',
      '查询结果行数不一致。',
    );
    return {
      ...this.scope,
      ...target,
      returned: Math.min(rows.length, limit),
      limit,
      limit_reached: rows.length >= limit,
      offset: a.offset ?? 0,
      ...(rows.length >= limit ? { next_offset: (a.offset ?? 0) + limit } : {}),
      rows: projectRows(rows, limit),
    };
  }
  async detail(order) {
    const { PermApplyOrderDetail: d } = await this.request('GetPermApplyOrderDetail', {
      OrderId: id(order),
    });
    check(
      d?.ApplyType && Number.isSafeInteger(Number(d.PermType)) && Number(d.PermType) > 0,
      'BAD_DMS_RESULT',
    );
    const resources = array(d.Resources, 'Resource');
    check(resources.length, 'BAD_DMS_RESULT');
    return { type: d.ApplyType, perm: Number(d.PermType), seconds: Number(d.Seconds), resources };
  }
  async base(order) {
    const { OrderBaseInfo: b } = await this.request('GetOrderBaseInfo', { OrderId: id(order) });
    check(b && id(b.OrderId) === id(order) && !!b.PluginType, 'BAD_ORDER', '请提供 DMS 工单号。');
    return b;
  }
  async order(order) {
    const b = await this.base(order);
    const d = b.PluginType === 'PERM_APPLY' ? await this.detail(order) : { resources: [] };
    const names = new Map();
    for (const resource of d.resources) {
      const info = resource.InstanceInfo || resource.DatabaseInfo || {};
      const owners = array(info.OwnerIds),
        labels = array(info.OwnerNickName);
      if (owners.length === labels.length)
        owners.forEach((owner, i) => names.set(String(owner), labels[i]));
    }
    const view = {
      ...this.scope,
      order_id: id(order),
      status: b.StatusCode,
      status_text: b.StatusDesc,
      workflow: b.WorkflowStatusDesc,
      created: b.CreateTime,
      order_type: b.PluginType,
      ...(d.type
        ? { scope: d.type, permission_mask: d.perm, query_only: d.perm === 1, days: d.seconds / 86400 }
        : {}),
      resources: d.resources.map((x) => ({
        ...pick(x.InstanceInfo || {}, 'InstanceId InstanceAlias EnvType'),
        ...pick(x.DatabaseInfo || {}, 'DbId SchemaName Logic'),
        ...pick(x.TableInfo || {}, 'TableId TableName'),
      })),
    };
    if (!b.WorkflowInstanceId) return clean({ ...view, approval: 'no_workflow' });
    let data;
    try {
      data = await this.request('GetApprovalDetail', { WorkflowInstanceId: id(b.WorkflowInstanceId) });
    } catch (e) {
      if (e instanceof Problem)
        return clean({ ...view, approval: 'unverified', approval_error: e.code });
      throw e;
    }
    const flow = data.ApprovalDetail;
    check(flow && id(flow.OrderId) === id(order), 'ORDER_MISMATCH');
    const current = array(flow.CurrentHandlers, 'CurrentHandler');
    for (const x of current) if (x.Id && x.NickName) names.set(String(x.Id), x.NickName);
    const person = (v) => ({ id: String(v), name: names.get(String(v)) || null });
    const nodes = array(flow.WorkflowNodes, 'WorkflowNode').map((n) => ({
      node: n.NodeName,
      state: n.WorkflowInsCode,
      time: n.OperateTime,
      operator: +n.OperatorId > 0 ? person(n.OperatorId) : null,
      candidates: array(n.AuditUserIdList, 'AuditUserIds').map(person),
    }));
    return clean({
      ...view,
      approval: flow.WorkflowInsCode,
      current_handlers: current.map((x) => person(x.Id)),
      nodes,
    });
  }
  async self() {
    const page = await this.page(
      'orders',
      { OrderResultType: 'AS_COMMITTER', OrderStatus: 'ALL' },
      1,
      3,
    );
    const own = new Set(page.rows.map((x) => id(x.CommitterId)));
    check(
      own.size === 1,
      'UNVERIFIED_APPLICANT',
      '无法从本人历史工单唯一确定 DMS 用户，请先在 DMS 核对。',
    );
    return [...own][0];
  }
  matches(r, a) {
    if (a.database_id)
      return (
        id(r.DatabaseInfo?.DbId) === a.database_id && [false, 'false'].includes(r.DatabaseInfo.Logic)
      );
    return (
      id(r.InstanceInfo?.InstanceId) === a.instance_id &&
      (!r.InstanceInfo.EnvType || r.InstanceInfo.EnvType === a.env)
    );
  }
  async prepare(a) {
    check(
      validText(a.reason) && a.reason.trim().length >= 6 && clean(a.reason) === a.reason,
      'INVALID_REASON',
      '请提供具体原因，避免任何敏感值。',
    );
    check(
      (a.level === 'database') === !!a.database_id,
      'INVALID_SCOPE',
      '申请单库必须提供数据库 ID，整实例不得携带库 ID。',
    );
    const target = await this.target(a),
      me = await this.self();
    const spec = {
      type: a.database_id ? 'DB' : 'INSTANT',
      permType: { QUERY: 1, EXPORT: 2, CHANGE: 4 }[a.permission ?? 'QUERY'],
      seconds: a.days * 86400,
      resources: [
        a.database_id
          ? { dbId: Number(target.database_id), logic: false }
          : { instanceId: Number(target.instance_id) },
      ],
    };
    for await (const row of this.all('orders', {
      OrderResultType: 'AS_COMMITTER',
      OrderStatus: 'RUNNING',
      PluginType: 'PERM_APPLY',
    })) {
      check(id(row.CommitterId) === me && row.PluginType === 'PERM_APPLY', 'ORDER_MISMATCH');
      const d = await this.detail(row.OrderId);
      if (!(d.perm & spec.permType)) continue;
      const match =
        d.type === spec.type
          ? d.resources.some((r) => this.matches(r, a))
          : d.type === 'INSTANT' &&
            d.resources.some((r) => this.matches(r, { ...a, database_id: null }));
      check(!match, 'DUPLICATE_ORDER', '已有相同范围或覆盖此库的待处理申请。', {
        order_id: id(row.OrderId),
      });
    }
    return { tenant: this.tid, target, me, spec };
  }
  async submit(item, guard) {
    const { args: a, prepared, scope } = item,
      now = await this.prepare(a);
    check(
      JSON.stringify(now) === JSON.stringify(prepared),
      'TARGET_CHANGED',
      '租户、用户或资源已变化，请重新核对。',
    );
    await guard();
    const receipt = {
      ...scope,
      command: component + 'CreateOrder',
      target: now.target,
      permission: a.permission ?? 'QUERY',
      days: a.days,
    };
    let order;
    try {
      const data = await this.request(
        'CreateOrder',
        {
          PluginType: 'PERM_APPLY',
          RelatedUserList: now.me,
          Comment: a.reason,
          PluginParam: JSON.stringify(now.spec),
        },
        true,
      );
      const ids = array(data.CreateOrderResult?.OrderIds, 'OrderId');
      check(ids.length === 1, 'BAD_ORDER');
      order = id(ids[0]);
    } catch {
      throw new Problem(
        'MUTATION_OUTCOME_UNKNOWN',
        '未取得唯一回执，请先查询本人权限工单，禁止重复提交。',
        receipt,
      );
    }
    const result = { ...receipt, submitted: true, order_id: order };
    try {
      await guard();
      const b = await this.base(order),
        d = await this.detail(order);
      const same =
        id(b.CommitterId) === now.me &&
        d.type === now.spec.type &&
        b.PluginType === 'PERM_APPLY' &&
        d.perm === now.spec.permType &&
        d.seconds === now.spec.seconds &&
        d.resources.length === 1 &&
        this.matches(d.resources[0], a);
      return {
        ...result,
        verification: same ? 'order_verified' : 'read_back_mismatch',
        status: clean(b.StatusCode),
      };
    } catch {
      return { ...result, verification: 'read_back_required' };
    }
  }
}
