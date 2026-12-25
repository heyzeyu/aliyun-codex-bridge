import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, symlink, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bridge } from '../mcp/bridge.mjs';
import { coverage, entries, Problem, compile } from '../mcp/catalog.mjs';
import { lifecycle, writes, reads, custom, expanded } from '../mcp/policy.mjs';
import { boundedSelect } from '../mcp/query.mjs';
import { clean } from '../mcp/results.mjs';
import { ossPrefix } from '../mcp/runtime.mjs';
import { OssTransfer } from '../mcp/oss.mjs';
import { tools } from '../mcp/tools.mjs';

const scope = { profile: 'example', region: 'cn-hangzhou' };
const code = (code) => (e) => e.code === code;
const confirm = (p, risk = p.risk) => ({
  preview_id: p.preview_id,
  confirmed: true,
  acknowledge_risk: risk,
});
function mock(request, oss) {
  const calls = [];
  const b = new Bridge({
    profiles: async () => [{ ...scope, active: true, configured: true, binding: 'one' }],
    identity: async () => ({ verified: true }),
    request: async (s, cmd, argv, write = false) => {
      const p = {};
      for (let i = 0; i < argv.length; i += 2) p[argv[i].slice(2)] = argv[i + 1];
      calls.push({ cmd, p, write });
      return request(cmd, p, write);
    },
    oss,
  });
  b.calls = calls;
  return b;
}
test('all catalog entries resolve to the declared transport and a known read-back', async () => {
  const b = mock();
  assert.equal(
    coverage.reads + coverage.writes,
    reads.size +
      writes.size +
      lifecycle.size +
      Object.keys(custom).length +
      coverage.native_reads +
      coverage.guarded,
  );
  for (const cmd of Object.keys(custom)) {
    const d = await b.call('describe_aliyun_command', { command: cmd });
    assert(d.input_schema && tools.some((t) => t.name === d.tool));
    assert(!reads.has(cmd) && !writes.has(cmd));
    await assert.rejects(b.call('read_aliyun_command', { command: cmd }), code('READ_NOT_ALLOWED'));
    await assert.rejects(
      b.call('preview_aliyun_change', { ...scope, command: cmd, parameters: {} }),
      code('WRITE_NOT_ALLOWED'),
    );
  }
  for (const [cmd, r] of [...lifecycle, ...writes]) {
    assert(reads.has(r.read), cmd);
    assert(!reads.has(cmd));
    assert.equal(entries.get(cmd).mode, 'write');
  }
  for (const cmd of [
    'ram ListAccessKeys',
    'kms GetSecretValue',
    'ecs DeleteInstance',
    'ecs RunCommand',
    'sls GetLogs',
    'sts AssumeRole',
  ])
    assert(!reads.has(cmd) && !writes.has(cmd));
  assert(coverage.executable_products > 200);
  assert.equal(b.calls.length, 0);
});
test('extended reads require explicit scalar projection, reserved flags are blocked', async () => {
  const command = 'dds DescribeDatabases';
  assert(expanded.schemas[command]);
  const b = mock(() => ({
    TotalCount: 1,
    Items: [{ DBName: 'demo', Config: 'omit', Authorization: 'omit', Nested: { direct: 1 } }],
  }));
  const a = { ...scope, command, parameters: { DBInstanceId: 'db-test' } };
  assert.equal((await b.call('read_aliyun_command', a)).data, undefined);
  assert.deepEqual(
    (
      await b.call('read_aliyun_command', {
        ...a,
        fields: ['DBName', 'Config', 'Authorization', 'Nested'],
      })
    ).rows,
    [{ DBName: 'demo' }],
  );
  for (const key of [
    'Endpoint',
    'RoleArn',
    'RegionId',
    'ClientToken',
    'Profile',
    '--config-path',
    'RealLoginUserUid',
  ])
    assert.throws(() => compile(command, { ...a.parameters, [key]: 'x' }, scope.region));
});
test('SQL subset has exact ceilings and no second statement, locking, side effects or arbitrary functions', () => {
  assert.equal(
    boundedSelect(" SELECT count(*) AS n FROM events WHERE state = 'ok'; ", 3).sql,
    "SELECT count(*) AS n FROM events WHERE state = 'ok' LIMIT 3",
  );
  assert.equal(boundedSelect('select 1 limit 1').limit, 1);
  assert.equal(boundedSelect('SELECT count(*) AS total', 2, true).limit, 2);
  for (const s of [
    'DELETE FROM x',
    'select 1; update t set a=1',
    'select 1 -- x',
    'select 1/*x*/',
    'select a from a for update',
    "select 1 into outfile 'x'",
    'select @x:=1',
    'select * from other.t',
    'select 1 union select 2',
    "select load_file('x')",
    'select 1 limit 101',
    'select 1 limit 1,20',
    'select 1 limit 1 offset 1',
    'select 1 limit 0',
    'SELECT (DELETE FROM t)',
    'select SLEEP (3)',
    'select schema.func(1)',
    'select arbitrary (1)',
    'select password as n from t',
    'select ' + String.fromCharCode(96) + 'doIt' + String.fromCharCode(96) + '(1)',
    "select get_lock('a',9)",
    'select col from a,b',
    'select 1 into @v',
  ])
    assert.throws(() => boundedSelect(s), code('UNSAFE_SQL'), s);
  assert.throws(() => boundedSelect('select *', 20, true));
  assert.throws(() => boundedSelect('select n from another', 20, true));
  assert.equal(clean('{"accessKeySecret":"sample"}'), '[private value]');
});
function dms(opts = {}) {
  const record = {
    InstanceId: 12,
    InstanceAlias: 'demo',
    EnvType: 'test',
    InstanceType: 'polardb',
    SellTrust: true,
    State: 'NORMAL',
    Host: 'hidden',
    AccountName: 'hidden',
  };
  const db = {
    DatabaseId: 44,
    InstanceId: 12,
    EnvType: 'test',
    State: 'NORMAL',
    SchemaName: 'demo',
    DbType: 'polardb',
  };
  const state = { record, db };
  const b = mock((cmd, p, write) => {
    const action = cmd.split(' ')[1],
      success = { Success: true };
    if (action === 'GetUserActiveTenant') return { ...success, Tenant: { Tid: 1, Status: 'ACTIVE' } };
    assert.equal(p.Tid, '1');
    if (action === 'ListInstances')
      return { ...success, TotalCount: 1, InstanceList: { Instance: [record] } };
    if (action === 'ListDatabases')
      return { ...success, TotalCount: 1, DatabaseList: { Database: [db] } };
    if (action === 'ListColumns')
      return { ...success, ColumnList: { Column: [{ ColumnName: 'a' }, { ColumnName: 'b' }] } };
    if (action === 'ListOrders') {
      assert.equal(p.OrderResultType, 'AS_COMMITTER');
      const list =
        p.OrderStatus === 'RUNNING' && !opts.pending
          ? []
          : [{ OrderId: 77, CommitterId: 9, PluginType: 'PERM_APPLY' }];
      return { ...success, TotalCount: list.length, Orders: { Order: list } };
    }
    if (action === 'ExecuteScript') {
      assert(!write && p.Logic === 'false' && p.DbId === '44');
      return {
        ...success,
        Results: {
          Result: [
            {
              Success: !opts.sqlError,
              Message: 'AccessDenied',
              Rows: ['{"ok":1,"password":"hidden"}'],
              RowCount: 1,
            },
          ],
        },
      };
    }
    if (action === 'CreateOrder') {
      assert(write);
      assert.equal(p.PluginType, 'PERM_APPLY');
      assert.equal(p.RelatedUserList, '9');
      state.spec = JSON.parse(p.PluginParam);
      if (opts.uncertain) throw Error('no response');
      return { ...success, CreateOrderResult: { OrderIds: [77] } };
    }
    if (action === 'GetOrderBaseInfo')
      return {
        ...success,
        OrderBaseInfo: {
          OrderId: 77,
          PluginType: 'PERM_APPLY',
          StatusCode: 'running',
          CommitterId: 9,
          WorkflowInstanceId: 102,
        },
      };
    if (action === 'GetPermApplyOrderDetail')
      return {
        ...success,
        PermApplyOrderDetail: {
          ApplyType: state.spec?.type || 'INSTANT',
          PermType: opts.mismatch ? 2 : 1,
          Seconds: 86400 * 7,
          Resources: [
            {
              InstanceInfo: {
                InstanceId: 12,
                EnvType: 'test',
                OwnerIds: [5, 6],
                OwnerNickName: ['A', 'B'],
              },
              DatabaseInfo: { DbId: 44, Logic: false },
            },
          ],
        },
      };
    if (action === 'GetApprovalDetail')
      return {
        ...success,
        ApprovalDetail: {
          OrderId: 77,
          WorkflowInsCode: 'RUNNING',
          CurrentHandlers: { CurrentHandler: [{ Id: 6, NickName: 'B' }] },
          WorkflowNodes: {
            WorkflowNode: [{ OperatorId: 5, AuditUserIdList: { AuditUserIds: [5, 6] } }],
          },
        },
      };
    throw Error('unexpected action');
  });
  b.state = state;
  return b;
}
const target = { ...scope, env: 'test', instance_id: '12', database_id: '44' };
const apply = { ...target, level: 'database', days: 7, reason: '开发联调问题排查' };
test('DMS metadata excludes host details, paginates columns and validates physical DB scope before SQL', async () => {
  const b = dms();
  const r = await b.call('browse_aliyun_dms', { kind: 'instances', env: 'test' });
  assert(!JSON.stringify(r).includes('hidden'));
  const col = await b.call('browse_aliyun_dms', {
    kind: 'columns',
    table_id: '9',
    page: 2,
    page_size: 1,
  });
  assert.equal(col.rows[0].ColumnName, 'b');
  const q = await b.call('query_aliyun_dms', { ...target, sql: 'select 1 as ok', limit: 7 });
  assert.equal(q.rows[0].ok, 1);
  assert(!JSON.stringify(q).includes('hidden'));
  assert.equal(b.calls.at(-1).p.Script, 'select 1 as ok LIMIT 7');
  for (const a of [
    { ...target, env: 'prod' },
    { ...target, instance_id: '22' },
    { ...target, database_id: '66' },
  ]) {
    const bad = dms();
    await assert.rejects(
      bad.call('query_aliyun_dms', { ...a, sql: 'select 1' }),
      code('TARGET_MISMATCH'),
    );
    assert(!bad.calls.some((x) => x.cmd.endsWith('ExecuteScript')));
  }
  await assert.rejects(
    dms({ sqlError: true }).call('query_aliyun_dms', { ...target, sql: 'select 1' }),
    code('ACCESS_DENIED'),
  );
});
test('DMS one applicant query only, one instance or physical database, receipt and approval read back', async () => {
  for (const level of ['instance', 'database']) {
    const a = { ...apply, level };
    if (level === 'instance') delete a.database_id;
    const b = dms(),
      p = await b.call('preview_aliyun_dms_permission', a);
    assert(!b.calls.some((x) => x.write));
    const result = await b.call('write_aliyun_command', confirm(p));
    assert.equal(result.verification, 'order_verified');
    assert.deepEqual(b.state.spec, {
      type: level === 'instance' ? 'INSTANT' : 'DB',
      permType: 1,
      seconds: 604800,
      resources: [level === 'instance' ? { instanceId: 12 } : { dbId: 44, logic: false }],
    });
    const o = await b.call('get_aliyun_dms_order', { ...scope, order_id: result.order_id });
    assert.equal(o.current_handlers[0].name, 'B');
    assert.equal(o.nodes[0].operator.name, 'A');
    assert.equal(o.nodes[0].candidates.length, 2);
    await assert.rejects(b.call('write_aliyun_command', confirm(p)), code('EXPIRED_TICKET'));
    assert.equal(b.calls.filter((x) => x.write).length, 1);
  }
});
test('orders fail closed on existing request, scope change, missing acknowledgment, ambiguous outcome', async () => {
  await assert.rejects(
    dms({ pending: true }).call('preview_aliyun_dms_permission', apply),
    code('DUPLICATE_ORDER'),
  );
  for (const reason of ['changed', 'ack', 'uncertain', 'mismatch']) {
    const b = dms({ [reason]: true }),
      p = await b.call('preview_aliyun_dms_permission', apply);
    if (reason === 'changed') b.state.record.State = 'DELETED';
    const task = b.call('write_aliyun_command', confirm(p, reason === 'ack' ? 'file' : 'permission'));
    if (reason === 'mismatch') assert.equal((await task).verification, 'read_back_mismatch');
    else
      await assert.rejects(
        task,
        code(
          {
            changed: 'TARGET_MISMATCH',
            ack: 'RISK_CONFIRMATION_REQUIRED',
            uncertain: 'MUTATION_OUTCOME_UNKNOWN',
          }[reason],
        ),
      );
    assert.equal(
      b.calls.filter((x) => x.write).length,
      ['mismatch', 'uncertain'].includes(reason) ? 1 : 0,
    );
  }
});
test('SLS requires field projection for search, bounded aggregate, incomplete results and redaction', async () => {
  const b = mock(() => ({
    meta: { progress: 'Incomplete', isAccurate: false },
    data: [{ msg: 'token=hidden', total: '4', secret: 'hidden' }],
  }));
  const q = { ...scope, project: 'demo-logs', logstore: 'test', from: 20, to: 80 };
  const r = await b.call('query_aliyun_logs', { ...q, fields: ['msg'] });
  assert(!JSON.stringify(r).includes('hidden'));
  assert(!r.complete);
  const sql = await b.call('query_aliyun_logs', { ...q, sql: 'SELECT count(*) AS total', limit: 2 });
  assert.equal(sql.rows[0].total, '4');
  assert.equal(JSON.parse(b.calls.at(-1).p.body).query, '* | SELECT count(*) AS total LIMIT 2');
  for (const a of [
    {},
    { fields: ['token'] },
    { sql: 'select * from t' },
    { search: '* | bad', fields: ['msg'] },
    { to: 999999, fields: ['msg'] },
    { project: 'x.foo.bar', fields: ['msg'] },
  ])
    await assert.rejects(b.call('query_aliyun_logs', { ...q, ...a }));
});
test('lifecycle cannot be forced, wrong risk aborts, restart is never verified from Running alone', async () => {
  for (const [command, r] of lifecycle) {
    const a = { ...scope, command, parameters: { [r.id]: 'i-demo' } };
    const b = mock((cmd, p, write) =>
      write
        ? {}
        : {
            [r.id]: 'i-demo',
            [r.field]:
              r.kind === 'start' && !b.calls.some((x) => x.write)
                ? r.stopped
                : r.kind === 'stop' && b.calls.some((x) => x.write)
                  ? r.stopped
                  : r.running,
          },
    );
    await assert.rejects(
      b.call('preview_aliyun_change', { ...a, parameters: { ...a.parameters, ForceStop: true } }),
    );
    const reject = await b.call('preview_aliyun_change', a);
    await assert.rejects(
      b.call('write_aliyun_command', confirm(reject, 'permission')),
      code('RISK_CONFIRMATION_REQUIRED'),
    );
    const p = await b.call('preview_aliyun_change', a);
    assert.equal(p.risk, 'high');
    const rs = await b.call('write_aliyun_command', confirm(p));
    assert.equal(rs.verification, r.kind === 'restart' ? 'read_back_required' : 'verified');
    assert.equal(b.calls.filter((x) => x.write).length, 1);
  }
});
test('OSS uses parent profile, handles singleton pages, blocks traversal, symlinks and local overwrite', async (t) => {
  const args = ossPrefix(scope);
  assert(args.indexOf('--profile') < args.indexOf('ossutil'));
  assert(args.includes(scope.profile));
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'oss-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const header = { Header: { 'Content-Length': ['3'], Etag: ['"900150983cd24fb0d6963f7d28e17f72"'] } };
  const b = mock(null, async (s, argv) => {
    if (argv[0] === 'cp') {
      await writeFile(argv[2], 'abc');
      return {};
    }
    if (argv[1] === 'list-buckets')
      return {
        Buckets: { Bucket: { Name: 'demo-bucket' } },
        IsTruncated: 'false',
        Owner: { Name: 'hidden' },
      };
    return header;
  });
  const rows = await b.call('browse_aliyun_oss', { kind: 'buckets' });
  assert.equal(rows.rows.length, 1);
  assert(!JSON.stringify(rows).includes('hidden'));
  const x = new OssTransfer(b.cli, scope, dir),
    a = { operation: 'download', bucket: 'demo-bucket', key: 'test/file.csv', filename: 'demo.csv' };
  for (const extra of [
    { key: '../file' },
    { key: 'test/*' },
    { filename: '../../other' },
    { filename: 'config.json' },
    { filename: '.env' },
    { operation: 'delete_version' },
  ])
    await assert.rejects(x.prepare({ ...a, ...extra }));
  const prepared = await x.prepare(a);
  const r = await x.apply({ args: a, prepared }, async () => {});
  assert.equal(r.verification, 'verified');
  assert.equal(await readFile(join(dir, a.filename), 'utf8'), 'abc');
  await assert.rejects(x.prepare(a), code('LOCAL_EXISTS'));
  await symlink(join(dir, a.filename), join(dir, 'link.txt'));
  await assert.rejects(x.prepare({ ...a, operation: 'upload', filename: 'link.txt' }));
});
test('OSS staged upload verifies changed files, forbids overwrite and version deletion targets exact ID', async (t) => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'oss-transfer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let exists = false,
    commits = 0;
  const cli = {
    oss: async (s, args, write) => {
      if (write) {
        commits++;
        if (args[1] === 'put-object') {
          assert(args.includes('--forbid-overwrite'));
          assert.equal(await readFile(new URL(args[args.indexOf('--body') + 1]), 'utf8'), 'abc');
          exists = true;
        } else {
          assert.equal(args[1], 'delete-object');
          assert.equal(args[args.indexOf('--version-id') + 1], 'v-1');
          exists = false;
        }
        return {};
      }
      if (!exists) throw new Problem('NO_OBJECT');
      return {
        Header: {
          'Content-Length': ['3'],
          Etag: ['900150983cd24fb0d6963f7d28e17f72'],
          'X-Oss-Version-Id': ['v-1'],
        },
      };
    },
  };
  const a = { operation: 'upload', bucket: 'demo-bucket', key: 'demo.txt', filename: 'demo.txt' },
    x = new OssTransfer(cli, scope, dir),
    guard = async () => {};
  const path = join(dir, a.filename);
  await writeFile(path, 'abc');
  const item = { args: a, prepared: await x.prepare(a) };
  await writeFile(path, 'xyz');
  await assert.rejects(x.apply(item, guard), code('TARGET_CHANGED'));
  assert.equal(commits, 0);
  await writeFile(path, 'abc');
  assert.equal((await x.apply(item, guard)).verification, 'verified');
  await assert.rejects(x.prepare(a), code('OBJECT_EXISTS'));
  const del = { bucket: a.bucket, key: a.key, operation: 'delete_version', version_id: 'v-1' };
  const prepared = await x.prepare(del);
  assert.equal((await x.apply({ args: del, prepared }, guard)).verification, 'verified');
  assert.equal(commits, 2);
});
