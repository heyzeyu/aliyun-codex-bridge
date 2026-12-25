import { Problem, check, validText } from './catalog.mjs';
import { boundedSelect } from './query.mjs';
import { clean } from './results.mjs';

const actions = {
  approval: 'ApproveOrder',
  change: 'CreateDataCorrectOrder',
  review: 'CreateSQLReviewOrder',
  export: 'CreateDataExportOrder',
};
const ids = (v) =>
  Array.isArray(v)
    ? v
    : Array.isArray(v?.CreateOrderResult)
      ? v.CreateOrderResult
      : Array.isArray(v?.OrderIds)
        ? v.OrderIds
        : [];
const text = (v) => validText(v) && v === v.trim() && clean(v) === v;
function changeText(sql) {
  check(
    text(sql) &&
      Buffer.byteLength(sql) <= 1024 &&
      !/[;\\#@]|--|\/\*|\*\//.test(sql) &&
      /^(?:update\s+[a-z_]\w*\s+set\s+.+\s+where\s+.+|delete\s+from\s+[a-z_]\w*\s+where\s+.+|insert\s+into\s+[a-z_]\w*\s*\([^)]+\)\s+values\s*\(.+\))$/i.test(
        sql,
      ) &&
      !/\b(?:select|load_file|outfile|dumpfile|call|sleep|benchmark|grant|revoke|execute|procedure|password|secret|access_key|token)\b/i.test(
        sql,
      ),
    'INVALID_DML',
    '变更工单仅允许单条带 WHERE 的 UPDATE 或 DELETE，或明确列名的 INSERT VALUES。SQL 与回滚内容各不超过 1 KiB。',
  );
  return sql;
}
export async function prepareOrder(d, a) {
  const kind = a.kind;
  const fields =
    kind === 'approval'
      ? ['decision', 'order_id']
      : [
          'instance_id',
          'database_id',
          'env',
          ...(kind === 'review'
            ? ['attachments', 'project']
            : ['rows', 'sql', 'classify', ...(kind === 'change' ? ['rollback_sql'] : [])]),
        ];
  check(
    Object.keys(a).every((k) => ['kind', 'profile', 'region', 'reason', ...fields].includes(k)) &&
      fields.every((k) => a[k] != null),
    'INVALID_ORDER_ARGUMENTS',
    '请提供本类型的完整字段，且不得混入其他工单参数。',
    { fields },
  );
  check(text(a.reason) && a.reason.length >= 6, 'INVALID_REASON');
  const action = actions[kind],
    me = await d.self();
  if (kind === 'approval') {
    const b = await d.base(a.order_id);
    check(
      b.CommitterId && String(b.CommitterId) !== me && b.WorkflowInstanceId,
      'INVALID_APPROVER',
      '不允许自行审批或操作无工作流的工单。',
    );
    const order = await d.order(a.order_id);
    check(
      order.current_handlers?.some((p) => p.id === me),
      'NOT_CURRENT_HANDLER',
      '当前账号不在待处理人列表。',
    );
    const params = {
      WorkflowInstanceId: String(b.WorkflowInstanceId),
      ApprovalType: a.decision,
      Comment: a.reason,
    };
    check(/^[1-9]\d+$/.test(params.WorkflowInstanceId), 'INVALID_ORDER');
    return {
      tenant: d.tid,
      me,
      action,
      params,
      view: {
        kind,
        decision: a.decision,
        reason: a.reason,
        order_id: a.order_id,
        order_type: b.PluginType,
        status: b.StatusCode,
        order_scope: order.resources,
        permission_mask: order.permission_mask,
        created: order.created,
        stage: order.nodes?.map((n) => [n.node, n.state]),
        last_modified: b.LastModifyTime,
      },
    };
  }
  const target = await d.target(a),
    db = Number(target.database_id),
    instance = Number(target.instance_id);
  let data;
  if (kind === 'review') {
    check(
      text(a.project) &&
        a.attachments.every(
          (x) => /^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,254}$/.test(x) && !x.includes('..') && text(x),
        ),
      'INVALID_ATTACHMENT',
      '只接受已有 DMS 审核附件的标识。',
    );
    data = { ProjectName: a.project, DbId: db, AttachmentKeyList: a.attachments };
  } else {
    check(text(a.classify), 'INVALID_CLASSIFICATION');
    if (kind === 'export') {
      const select = boundedSelect(a.sql, a.rows, false, 0, true);
      data = {
        DbId: db,
        InstanceId: instance,
        Logic: false,
        AffectRows: a.rows,
        Classify: a.classify,
        IgnoreAffectRows: false,
        ExeSQL: select.sql,
      };
    } else {
      data = {
        Classify: a.classify,
        EstimateAffectRows: a.rows,
        ExecMode: 'COMMITOR',
        SqlType: 'TEXT',
        ExecSQL: changeText(a.sql),
        RollbackSqlType: 'TEXT',
        RollbackSQL: changeText(a.rollback_sql),
        DbItemList: [{ DbId: db, Logic: false, InstanceId: instance }],
      };
    }
  }
  const params = {
    Comment: a.reason,
    [kind === 'export' ? 'PluginParam' : 'Param']: JSON.stringify(data),
  };
  return {
    tenant: d.tid,
    me,
    action,
    params,
    view: { ...target, kind, reason: a.reason, request: data },
  };
}
export async function submitOrder(d, item, guard) {
  const { args: a, prepared, scope } = item,
    now = await prepareOrder(d, a);
  check(
    JSON.stringify(now) === JSON.stringify(prepared),
    'TARGET_CHANGED',
    '目标、审批节点或本人身份发生变化，请重新核对。',
  );
  await guard();
  const receipt = {
    ...scope,
    command: 'dms-enterprise ' + now.action,
    ...(a.order_id ? { order_id: a.order_id } : {}),
  };
  let orderId = a.order_id;
  try {
    const raw = await d.request(now.action, now.params, true);
    if (a.kind !== 'approval') {
      const list = ids(raw.CreateOrderResult);
      check(list.length === 1 && /^[1-9]\d+$/.test(String(list[0])), 'BAD_ORDER');
      orderId = String(list[0]);
    }
  } catch {
    throw new Problem(
      'MUTATION_OUTCOME_UNKNOWN',
      '工单提交结果未知。请核对本人发起或处理的工单，不要重复提交。',
      receipt,
    );
  }
  const result = { ...receipt, submitted: true, order_id: orderId };
  try {
    await guard();
    const b = await d.base(orderId);
    if (a.kind !== 'approval') check(String(b.CommitterId) === now.me, 'ORDER_MISMATCH');
    return {
      ...result,
      verification: 'read_back_observed',
      status: clean(b.StatusCode),
      order_type: clean(b.PluginType),
    };
  } catch {
    return { ...result, verification: 'read_back_required' };
  }
}
