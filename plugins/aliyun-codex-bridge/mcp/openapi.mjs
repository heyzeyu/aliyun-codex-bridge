import { check, Problem, compile, entries } from './catalog.mjs';
import { native, custom } from './policy.mjs';
import { nativeArgs, pagination } from './native-input.mjs';
import { present, clean, isPrivate } from './results.mjs';
import { createHash } from 'node:crypto';

function requireCommand(command) {
  const i = entries.get(command);
  check(
    i && !custom[command] && i.mode !== 'catalog',
    'WRONG_ROUTE',
    '请先 describe，按该命令的专用入口或本机人工流程操作。',
  );
  return i;
}
function checkedMetadata(command) {
  const info = native[command];
  return info?.conditional ? { ...info, mode: 'write' } : info;
}
export async function openApi(b, a) {
  if (native[a.command]?.conditional) {
    check(
      a.dry_run !== false && !a.fields && !a.view,
      'PREVIEW_REQUIRED',
      '待验证接口只接受先预演后确认。',
    );
    return nativePreview(b, { ...a, parameters: a.parameters ?? {} });
  }
  const info = requireCommand(a.command);
  const { command, parameters = {}, fields, view } = a;
  if (info.mode === 'write') {
    check(
      a.dry_run !== false && !fields && !view,
      'PREVIEW_REQUIRED',
      '变更必须先预演，再由统一确认入口提交。',
    );
    return b.preview({
      profile: a.profile,
      region: a.region,
      command,
      parameters,
      ...(a.read_back ? { read_back: a.read_back } : {}),
      ...(a.result_fields ? { result_fields: a.result_fields } : {}),
    });
  }
  check(!a.read_back && !a.result_fields, 'INVALID_ARGUMENT');
  if (a.dry_run === false) return b.read(a);
  const argv = compile(command, parameters, a.region);
  const help = native[command] ?? (await b.cli.help(info)).api.operation;
  const schema = native[command] ?? { version: info.version, method: help.method, style: help.apiStyle };
  const preflight = await b.cli.preflight(command, a.region, argv, schema);
  return {
    profile: a.profile,
    region: a.region,
    command,
    mode: 'read',
    local_only: true,
    submitted: false,
    preflight,
  };
}
function cleanReceipt(response, fields) {
  const out = {};
  for (const [k, v] of Object.entries(response || {})) {
    if (
      (/^(?:RequestId|request_id|OrderId|TaskId|JobId|PipelineRunId|RecordId|RefreshTaskId|PushTaskId|SnapshotId|BackupJobId|DBInstanceId|DBClusterId|InstanceId|RunId|ClusterId|OperationId|ResourceId|ResourceGroupId|Status|Code|Success)$/i.test(
        k,
      ) ||
        fields?.includes(k)) &&
      !isPrivate(k) &&
      ['string', 'number', 'boolean'].includes(typeof v) &&
      String(v).length <= 200
    )
      out[k] = clean(v);
  }
  return out;
}
export function pageToken(raw, info, previous) {
  const p = info.parameters.find((p) => pagination.test(p.name) && p.type === 'string');
  if (!p) return;
  const v =
    raw.NextToken ??
    raw.nextToken ??
    raw.next_token ??
    raw.NextMarker ??
    raw.nextMarker ??
    raw.nextPageToken ??
    raw.NextPageToken ??
    raw.NextContinuationToken ??
    raw.Data?.NextToken ??
    raw.data?.nextToken;
  if (!v) return;
  check(
    typeof v === 'string' &&
      /^[A-Za-z0-9+/_=.%-]{1,4096}$/.test(v) &&
      !v.startsWith('-') &&
      v !== previous,
    'PAGINATION_ERROR',
    '分页游标重复或无效。',
  );
  return { name: p.name, value: v };
}
export async function nativeRead(b, scope, binding, a, token) {
  const { command, parameters = {}, fields } = a;
  const info = native[command];
  check(info?.mode === 'read', 'READ_NOT_ALLOWED');
  const argv = nativeArgs(info, parameters, scope.region, token);
  await b.cli.preflight(command, scope.region, argv, info);
  check((await b.context(scope)).binding === binding, 'PROFILE_CHANGED');
  const raw = await b.cli.request(scope, command, argv);
  const next = pageToken(raw, info, token?.value);
  const result = present(raw, parameters, a.view ?? (fields ? 'data' : 'summary'), fields, true);
  if (next) {
    result.next_cursor = b.cursors.put({
      token: next,
      binding,
      args: { ...structuredClone(a), ...scope },
    });
    result.stats.has_more = true;
  }
  return { ...scope, command, ...result };
}
const fingerprint = (obj) => createHash('sha256').update(JSON.stringify(obj)).digest('hex');
const compare = (a, b) => fingerprint(a) === fingerprint(b);
function readback(item) {
  const { command, parameters: p, read_back: r } = item;
  if (r) {
    check(
      !readback({ ...item, read_back: null }),
      'FIXED_READ_BACK',
      '该操作已绑定系统回读，不能替换。',
    );
    check(
      Object.keys(r).every((k) => ['command', 'parameters', 'fields'].includes(k)) &&
        requireCommand(r.command).mode === 'read' &&
        r.command.split(' ')[0] === command.split(' ')[0] &&
        r.parameters &&
        Object.getPrototypeOf(r.parameters) === Object.prototype &&
        Object.keys(r.parameters).length &&
        Array.isArray(r.fields) &&
        r.fields.length &&
        r.fields.length < 12 &&
        r.fields.every((x) => typeof x === 'string' && /^[A-Za-z_]\w{0,79}$/.test(x) && !isPrivate(x)),
      'BAD_READ_BACK',
      '核对命令必须是同一产品的通用读接口，需提供定位参数和非敏感 fields。',
    );
    compile(r.command, r.parameters, item.scope.region);
    return r;
  }
  if (/^alidns (UpdateDomainRecord|DeleteDomainRecord|SetDomainRecordStatus)$/.test(command))
    return {
      command: 'alidns DescribeDomainRecordInfo',
      parameters: { RecordId: p.RecordId },
      fields: ['RecordId', 'RR', 'Type', 'Value', 'Status', 'DomainName'],
    };
  if (/^ecs (DeleteInstance|ModifyInstanceSpec)$/.test(command))
    return {
      command: 'ecs DescribeInstanceAttribute',
      parameters: { InstanceId: p.InstanceId },
      fields: ['InstanceId', 'InstanceName', 'Status', 'InstanceType'],
    };
  if (
    /^rds (DeleteDBInstance|ModifyDBInstanceSpec|CreateBackup|CreateDatabase|ModifySecurityIps)$/.test(
      command,
    )
  )
    return {
      command: 'rds DescribeDBInstanceAttribute',
      parameters: { DBInstanceId: p.DBInstanceId },
      fields: ['DBInstanceId', 'DBInstanceStatus', 'DBInstanceDescription'],
    };
  if (/^polardb (CreateBackup|ModifyDBCluster|DeleteDBCluster)$/.test(command))
    return {
      command: 'polardb DescribeDBClusterAttribute',
      parameters: { DBClusterId: p.DBClusterId },
      fields: ['DBClusterId', 'DBClusterStatus', 'DBClusterDescription'],
    };
  if (/^slb (Add|Remove|Set)BackendServers$/.test(command))
    return {
      command: 'slb DescribeLoadBalancerAttribute',
      parameters: { LoadBalancerId: p.LoadBalancerId },
      fields: ['LoadBalancerId', 'LoadBalancerName', 'LoadBalancerStatus'],
    };
  if (command === 'devops StartPipelineRun')
    return {
      command: 'devops GetPipeline',
      parameters: { organizationId: p.organizationId, pipelineId: p.pipelineId },
      fields: ['id', 'name', 'pipelineId', 'pipelineName'],
    };
}
async function snapshot(b, scope, r) {
  if (!r) return;
  const argv = compile(r.command, r.parameters, scope.region);
  if (native[r.command]) await b.cli.preflight(r.command, scope.region, argv, native[r.command]);
  const raw = await b.cli.request(scope, r.command, argv);
  const rows = present(
    raw,
    r.parameters,
    'data',
    r.fields,
    r.command !== 'alidns DescribeDomainRecordInfo',
  ).rows;
  check(rows.length > 0 && rows.length <= 20, 'UNVERIFIED_TARGET', '回读未定位到目标，请核对资源标识。');
  for (const [key, val] of Object.entries(r.parameters)) {
    if (/Id$/i.test(key) && r.fields.includes(key))
      check(
        rows.some((x) => String(x[key]) === String(val)),
        'TARGET_MISMATCH',
      );
  }
  check(JSON.stringify(rows).length < 8000, 'OUTPUT_LIMIT');
  return rows;
}
export async function nativePreview(b, a) {
  const { command, parameters, read_back } = a,
    info = checkedMetadata(command);
  check(info?.mode === 'write', 'WRITE_NOT_ALLOWED');
  const ctx = await b.context(a),
    { scope } = ctx;
  const issued = {};
  const argv = nativeArgs(info, parameters, scope.region, undefined, issued);
  const compiled = await b.cli.preflight(command, scope.region, argv, info);
  const item = { kind: 'openapi', command, scope, parameters, argv, read_back };
  const r = readback(item);
  const before = await snapshot(b, scope, r);
  const identity = await b.cli.identity(scope);
  check(identity.verified && identity.principal_ref, 'IDENTITY_UNVERIFIED');
  check((await b.context(scope)).binding === ctx.binding, 'PROFILE_CHANGED');
  const prepared = structuredClone({
    command,
    parameters,
    argv,
    read_back: r,
    before,
    issued,
    principal: identity.principal_ref,
  });
  const impact = /^(Delete|Remove|Destroy|Drop|Release|Terminate|Cancel|Revoke|Reset|Disable|Stop)/.test(
    command.split(' ')[1],
  )
    ? '可能中断业务、删除资源或撤销权限。'
    : info.risk === 'permission'
      ? '将改变身份、策略或授权。'
      : '操作可能写入、触发外部任务或产生费用。';
  const display = Object.fromEntries(
    Object.entries(parameters).map(([k, v]) => [k, pagination.test(k) ? '[分页标记]' : v]),
  );
  return b.special(ctx, 'openapi', a, prepared, info.risk, {
    command,
    impact,
    account_hint: identity.account_hint,
    principal_ref: identity.principal_ref,
    parameters: display,
    conditional: !!info.conditional,
    generated_fields: Object.keys(issued),
    result_fields: a.result_fields,
    preflight: compiled,
    before,
    read_back: r ?? null,
    automatic_verification: !!r,
    operation: info.operation,
  });
}
export async function nativeApply(b, item, guard, identity) {
  const { scope, prepared: p } = item,
    { command, parameters, read_back: r } = p;
  check(p.principal === identity.principal_ref, 'PROFILE_CHANGED');
  const info = checkedMetadata(command);
  check(info?.mode === 'write' && info.risk === item.risk, 'POLICY_MISMATCH');
  const argv = nativeArgs(info, parameters, scope.region, undefined, p.issued);
  check(compare(argv, p.argv), 'TARGET_CHANGED');
  await b.cli.preflight(command, scope.region, argv, info);
  const current = await snapshot(b, scope, r);
  if (r) check(compare(current, p.before), 'TARGET_CHANGED', '目标已变化，请重新预览。');
  await guard();
  const receipt = { ...scope, command, read_back: r?.command };
  let raw;
  try {
    raw = await b.cli.request(scope, command, argv, true);
  } catch (e) {
    if (e instanceof Problem && ['CLI_POLICY', 'ACCESS_DENIED', 'INVALID_REQUEST'].includes(e.code))
      throw e;
    throw new Problem(
      'MUTATION_OUTCOME_UNKNOWN',
      '没有收到明确回执，请先核对资源或任务，禁止自动重试。',
      { ...receipt, retry: false },
    );
  }
  const response = {
    ...receipt,
    submitted: true,
    receipt: cleanReceipt(raw),
    verification: 'read_back_required',
  };
  if (item.args.result_fields) {
    try {
      const data = present(raw, {}, 'data', item.args.result_fields, true);
      const rows = [];
      let length = 0;
      for (const row of data.rows) {
        length += JSON.stringify(row).length;
        if (length > 18000 || rows.length >= 100) break;
        rows.push(row);
      }
      response.rows = rows;
      response.truncated = rows.length < data.rows.length;
    } catch {
      response.projection_error = 'FIELDS_NOT_FOUND';
    }
  }
  try {
    await guard();
    let follow = r;
    if (command === 'devops StartPipelineRun' && Number.isSafeInteger(+raw.pipelineRunId))
      follow = {
        command: 'devops GetPipelineRun',
        parameters: {
          organizationId: parameters.organizationId,
          pipelineId: parameters.pipelineId,
          pipelineRunId: +raw.pipelineRunId,
        },
        fields: ['id', 'pipelineRunId', 'status', 'createTime'],
      };
    if (command === 'alidns AddDomainRecord' && raw.RecordId)
      follow = {
        command: 'alidns DescribeDomainRecordInfo',
        parameters: { RecordId: String(raw.RecordId) },
        fields: ['RecordId', 'RR', 'Type', 'Value', 'Status', 'DomainName'],
      };
    if (!follow) return response;
    const observed = await snapshot(b, scope, follow);
    const dns =
      /^alidns (AddDomainRecord|UpdateDomainRecord|SetDomainRecordStatus)$/.test(command) &&
      !item.args.read_back;
    const expected = Object.entries(parameters).filter(([k]) =>
      ['RR', 'Type', 'Value', 'Status', 'DomainName', 'RecordId'].includes(k),
    );
    const verified =
      dns &&
      expected.length > 0 &&
      observed.length === 1 &&
      expected.every(([k, v]) => observed[0][k] === v);
    return {
      ...response,
      read_back: follow.command,
      observed,
      verification: verified ? 'verified' : dns ? 'read_back_mismatch' : 'read_back_observed',
    };
  } catch (e) {
    return { ...response, read_back_error: e instanceof Problem ? e.code : 'UNVERIFIED' };
  }
}
