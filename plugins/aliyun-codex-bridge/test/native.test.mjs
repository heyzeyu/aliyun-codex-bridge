import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, readFile, writeFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Bridge } from '../mcp/bridge.mjs';
import { entries, Problem, coverage, compile } from '../mcp/catalog.mjs';
import { native } from '../mcp/policy.mjs';
import { parseDry } from '../mcp/native-input.mjs';
import { boundedSelect } from '../mcp/query.mjs';
import { OssBatch, OssTransfer } from '../mcp/oss.mjs';
import { prepareOrder, submitOrder } from '../mcp/dms-orders.mjs';
import { Ack } from '../mcp/ack.mjs';
import { RedisStore, decode } from '../mcp/redis.mjs';
const scope = { profile: 'demo', region: 'cn-hangzhou' };
const yes = (p) => ({ preview_id: p.preview_id, confirmed: true, acknowledge_risk: p.risk });
const code = (k) => (e) => e.code === k;
function fake(req) {
  const requests = [];
  const b = new Bridge({
    profiles: async () => [{ ...scope, binding: 'bound', active: true, configured: true }],
    identity: async () => ({ verified: true, principal_ref: 'demo' }),
    preflight: async (command, region, argv, info) => ({ compiled: true, method: info.method }),
    request: async (s, cmd, args, write = false) => {
      requests.push({ cmd, args, write });
      return req(cmd, args, write);
    },
  });
  b.requests = requests;
  return b;
}
test('exact partition and mandatory offline evidence for all native routes', () => {
  assert.equal(coverage.terminal + coverage.reference, coverage.catalog_only);
  assert.equal(coverage.commands, entries.size);
  for (const [cmd, d] of Object.entries(native)) {
    const e = entries.get(cmd);
    assert.equal(e.route, d.route);
    assert.equal(e.mode, d.mode);
    if (e.route === 'native') {
      assert.equal(e.version, d.version);
      assert.ok(d.sample_region && !e.deprecated);
      if (e.mode === 'read') assert(!['PUT', 'DELETE', 'PATCH'].includes(d.method));
      else assert(['permission', 'high'].includes(d.risk));
    }
  }
  for (const cmd of [
    'devops ListPipelines',
    'sls ListAlerts',
    'ram ListRoles',
    'dms-enterprise ListUserPermissions',
    'r-kvstore DescribeDBInstanceNetInfo',
  ])
    assert.equal(entries.get(cmd).mode, 'read', cmd);
  for (const cmd of [
    'ecs DeleteInstance',
    'rds CreateDatabase',
    'alidns AddDomainRecord',
    'cdn RefreshObjectCaches',
    'slb AddBackendServers',
    'cs ScaleClusterNodePool',
    'ram AttachPolicyToUser',
    'sls CreateIndex',
    'devops StartPipelineRun',
  ])
    assert.equal(entries.get(cmd).mode, 'write', cmd);
  for (const cmd of [
    'ram ListAccessKeys',
    'kms GetSecretValue',
    'sts AssumeRole',
    'ecs RunCommand',
    'arms GetPrometheusApiToken',
  ])
    assert.equal(entries.get(cmd).mode, 'catalog');
});
test('strict argument shape, arrays, host, nested credentials and request path', () => {
  const make = (cmd, o) => compile(cmd, o, scope.region);
  const r = make('ecs StartInstances', { InstanceId: ['i-example', 'i-test'] });
  assert(r.includes('--InstanceId.1') && r.includes('--InstanceId.2'));
  const d = { project: 'demo-project', body: { logstoreName: 'demo', ttl: 7, shardCount: 1 } };
  assert(make('sls CreateLogStore', d).includes(JSON.stringify(d.body)));
  for (const bad of [
    { project: 'evil.example.com' },
    { body: { nested: [{ access_key_secret: 'sensitive' }] } },
    { body: 'file:///private/invalid' },
    { profile: 'other' },
    { body: { extra: '{"password":"bad"}' } },
    { body: { ownerId: 23 } },
    { body: { options: { endpoint: 'bad' } } },
    { body: { a: '@local' } },
    { body: JSON.parse('{"__proto__":{"x":"bad"}}') },
    { '--header': 'bad' },
  ])
    assert.throws(() => make('sls CreateLogStore', { ...d, ...bad }));
  assert.throws(() => make('devops GetPipeline', { organizationId: '../org', pipelineId: 3 }));
  assert.throws(
    () =>
      parseDry(
        'Style: ROA\nEndpoint: test\nMethod: GET\nPathname: /a/[id]',
        { style: 'ROA', method: 'GET' },
        'x Y',
      ),
    code('DRY_RUN_MISMATCH'),
  );
});
test('raw path bypasses and direct mutations cannot enter read or preflight', async () => {
  const b = fake(() => ({}));
  const a = {
    ...scope,
    command: 'sls CreateLogStore',
    parameters: { project: 'demo-project', body: { ttl: 5, logstoreName: 'sample' } },
  };
  await assert.rejects(b.call('read_aliyun_command', a), code('READ_NOT_ALLOWED'));
  await assert.rejects(
    b.call('call_aliyun_openapi', { ...a, dry_run: false }),
    code('PREVIEW_REQUIRED'),
  );
  for (const command of [
    'dms-enterprise ExecuteScript',
    'dms-enterprise CreateOrder',
    'dms-enterprise ApproveOrder',
    'sts AssumeRole',
    'ecs DeleteInstance --yes',
    'https://other.example/path',
  ])
    await assert.rejects(b.call('call_aliyun_openapi', { ...a, command }));
  assert.equal(b.requests.length, 0);
});
test('new read route defaults to preflight, cursors survive lower camel case, no secret output', async () => {
  let count = 0;
  const b = fake((cmd, argv) => {
    count++;
    assert.equal(cmd, 'devops ListPipelines');
    if (count === 2) assert(argv.includes('next1'));
    return {
      pipelines: [{ pipelineId: 4, pipelineName: 'demo', accessToken: 'bad' }],
      totalCount: 2,
      nextToken: count === 1 ? 'next1' : '',
    };
  });
  const a = {
    ...scope,
    command: 'devops ListPipelines',
    parameters: { organizationId: 'demo', nextToken: '0', maxResults: 1 },
    fields: ['pipelineName', 'accessToken'],
  };
  const p = await b.call('call_aliyun_openapi', a);
  assert(p.preflight.compiled && p.local_only && count === 0);
  const r = await b.call('call_aliyun_openapi', { ...a, dry_run: false });
  assert.equal(r.rows[0].pipelineName, 'demo');
  assert.equal(r.stats.total, 2);
  assert(!JSON.stringify(r).includes('bad'));
  assert(r.next_cursor);
  await b.call('read_aliyun_command', { cursor: r.next_cursor });
  await assert.rejects(b.call('read_aliyun_command', { cursor: r.next_cursor }), code('EXPIRED_TICKET'));
});
test('guarded request binds identity and payload, no success inferred from task receipt', async () => {
  let writes = 0;
  const b = fake((c, args, w) => {
    assert(w);
    writes++;
    assert.equal(c, 'cdn RefreshObjectCaches');
    assert(args.includes('https://cdn.example.com/item'));
    return { RefreshTaskId: 'task', Token: 'not returned' };
  });
  const a = {
    ...scope,
    command: 'cdn RefreshObjectCaches',
    parameters: { ObjectPath: 'https://cdn.example.com/item' },
  };
  const p = await b.call('call_aliyun_openapi', a);
  assert.equal(writes, 0);
  assert.equal(p.risk, 'high');
  a.parameters.ObjectPath = 'https://cdn.example.com/other';
  const r = await b.call('write_aliyun_command', yes(p));
  assert.equal(writes, 1);
  assert.equal(r.receipt.RefreshTaskId, 'task');
  assert(!JSON.stringify(r).includes('not returned'));
  assert.equal(r.verification, 'read_back_required');
  await assert.rejects(b.call('write_aliyun_command', yes(p)), code('EXPIRED_TICKET'));
  const q = await b.call('preview_aliyun_change', a);
  b.cli.identity = async () => ({ verified: true, principal_ref: 'other' });
  await assert.rejects(b.call('write_aliyun_command', yes(q)), code('PROFILE_CHANGED'));
  assert.equal(writes, 1);
});
test('pre-read target drift stops DNS mutation, uncertain write is never replayed', async () => {
  for (const state of ['drift', 'ok', 'timeout']) {
    let value = '192.0.2.1',
      writes = 0;
    const b = fake((cmd, args, write) => {
      if (write) {
        writes++;
        if (state === 'timeout') throw Error('timeout');
        value = '192.0.2.2';
        return { RecordId: '22' };
      }
      return { RecordId: '22', Type: 'A', RR: 'www', Value: value };
    });
    const a = {
      ...scope,
      command: 'alidns UpdateDomainRecord',
      parameters: { RecordId: '22', RR: 'www', Type: 'A', Value: '192.0.2.2' },
    };
    const p = await b.call('preview_aliyun_change', a);
    if (state === 'drift') value = '192.0.2.3';
    const task = b.call('write_aliyun_command', yes(p));
    if (state === 'ok') assert.equal((await task).verification, 'verified');
    else
      await assert.rejects(
        task,
        code(state === 'drift' ? 'TARGET_CHANGED' : 'MUTATION_OUTCOME_UNKNOWN'),
      );
    assert.equal(writes, state === 'drift' ? 0 : 1);
  }
});
test('interactive routes cannot take secrets, shell strings or cloud payloads through MCP', async () => {
  const b = fake(() => ({}));
  for (const a of [
    { command: 'ecs DeleteInstance' },
    { extension: 'ossutil --help' },
    { extension: 'ossutil', parameters: {} },
    { command: 'ram ListAccessKeys', args: ['foo'] },
    { command: 'sts AssumeRole', extension: 'ossutil' },
  ])
    await assert.rejects(b.call('prepare_aliyun_terminal', { ...scope, ...a }));
  const p = await b.call('prepare_aliyun_terminal', { ...scope, command: 'ram ListAccessKeys' });
  assert(p.local_only && !p.submitted && p.manual_review_required);
  assert.equal(b.requests.length, 0);
});
test('SELECT joins, CTE, grouped subqueries and offset without crossing database or executing a nested function', () => {
  for (const q of [
    'SELECT a.id,b.name FROM user a JOIN info b ON a.id=b.id',
    'WITH t AS (SELECT id FROM demo) SELECT t.id FROM t',
    'SELECT a.n FROM (SELECT 1 AS n) a JOIN (SELECT 1 AS n) b ON b.n=a.n',
    'SELECT id FROM t WHERE id IN (SELECT id FROM b) ORDER BY id',
  ])
    assert(boundedSelect(q, 150, false, 10).sql.endsWith('LIMIT 150 OFFSET 10'));
  for (const q of [
    'SELECT x FROM a JOIN other.b ON 1=1',
    'SELECT a.id FROM db.a',
    'SELECT a.b.c FROM a',
    'WITH t AS (DELETE FROM a) SELECT 1',
    'SELECT x FROM (SELECT * FROM other.db) t',
    'SELECT a.bad(1) FROM a',
    'SELECT x FROM a WHERE a.id IN (SELECT LOAD_FILE(1))',
    'SELECT foo FROM t INTO OUTFILE x',
    'SELECT x FROM a; DELETE FROM b',
    'SELECT (SELECT secret FROM b) FROM a',
  ])
    assert.throws(() => boundedSelect(q), code('UNSAFE_SQL'), q);
});
test('DMS export, change and review create orders only, approvals require current handler and prohibit self-approval', async () => {
  const target = { instance_id: '12', database_id: '34', env: 'test' };
  let owner = '20',
    calls = 0;
  const d = {
    tid: '1',
    self: async () => '20',
    target: async () => target,
    base: async (id) => ({
      OrderId: id,
      CommitterId: owner,
      WorkflowInstanceId: 44,
      PluginType: 'DEMO',
    }),
    order: async () => ({ current_handlers: [{ id: '20' }] }),
    request: async (action, p, w) => {
      assert(w);
      calls++;
      assert(!['ExecuteScript', 'CreateOrder'].includes(action));
      return { CreateOrderResult: { CreateOrderResult: [71] } };
    },
  };
  const guard = async () => {};
  for (const spec of [
    { kind: 'export', rows: 50, classify: 'test', sql: 'select id from demo' },
    {
      kind: 'change',
      rows: 1,
      classify: 'test',
      sql: 'update demo set n=1 where id=1',
      rollback_sql: 'update demo set n=0 where id=1',
    },
    { kind: 'review', project: 'demo', attachments: ['review-1'] },
  ]) {
    const args = { ...target, ...spec, reason: '开发联调测试需求' };
    const prepared = await prepareOrder(d, args);
    if (args.kind === 'change') assert.equal(prepared.view.request.ExecMode, 'COMMITOR');
    const result = await submitOrder(d, { scope, args, prepared }, guard);
    assert.equal(result.order_id, '71');
    assert.equal(result.verification, 'read_back_observed');
  }
  const a = { kind: 'approval', reason: '已核实测试变更范围', decision: 'REJECT', order_id: '45' };
  await assert.rejects(prepareOrder(d, a), code('INVALID_APPROVER'));
  owner = '21';
  const prepared = await prepareOrder(d, a);
  d.order = async () => ({ current_handlers: [] });
  await assert.rejects(submitOrder(d, { scope, args: a, prepared }, guard), code('NOT_CURRENT_HANDLER'));
  assert.equal(calls, 3);
});
test('Redis RESP framing, exact scope, redaction, race protection and transactional receipt', async () => {
  assert.deepEqual(decode(Buffer.from('*2\r\n$3\r\nabc\r\n:1\r\n'))[0], ['abc', 1]);
  assert.equal(decode(Buffer.from('$5\r\nxx')), undefined);
  assert.throws(() => decode(Buffer.from('-AUTH bad\r\n')), code('REDIS_REJECTED'));
  const cli = {
    request: async () => ({
      Instances: {
        DBInstanceAttribute: [
          {
            InstanceId: 'r-demo',
            RegionId: scope.region,
            InstanceStatus: 'Normal',
            ConnectionDomain: 'r-demo.redis.rds.aliyuncs.com',
            Port: 6379,
          },
        ],
      },
    }),
  };
  let value = 'start',
    writes = 0,
    staged;
  const transport = async (s, a, e, fn) =>
    fn(async (c, k, v) => {
      if (c === 'GET') return value;
      if (c === 'SET') {
        staged = v;
        return 'QUEUED';
      }
      if (c === 'EXEC') {
        writes++;
        value = staged;
        return ['OK'];
      }
      return 'OK';
    });
  const store = new RedisStore(cli, scope, transport),
    a = { operation: 'SET', instance_id: 'r-demo', key: 'demo:1', value: 'end', ttl_seconds: 90 };
  await assert.rejects(store.read({ ...a, operation: 'GET', key: 'session:1' }));
  const prepared = await store.prepare(a);
  value = 'other';
  await assert.rejects(
    store.apply({ args: a, prepared }, async () => {}),
    code('TARGET_CHANGED'),
  );
  assert.equal(writes, 0);
  value = 'start';
  assert.equal((await store.apply({ args: a, prepared }, async () => {})).verification, 'verified');
  assert.equal(writes, 1);
});
test('ACK endpoint and resource version rechecked before patch and status is not confused with rollout', async () => {
  const endpoint = 'https://example.invalid:6443';
  let server = endpoint,
    version = '1',
    count = 1,
    patches = 0;
  const cli = {
    request: async () => ({
      cluster_id: 'c-demo',
      region_id: scope.region,
      master_url: JSON.stringify({ url: endpoint }),
    }),
  };
  const run = async (c, args) => {
    if (args.includes('config')) return server;
    if (args.includes('patch')) {
      patches++;
      const patch = JSON.parse(args[args.indexOf('-p') + 1]);
      assert.equal(patch[1].value, version);
      count = patch.at(-1).value;
    }
    return {
      metadata: {
        name: 'demo',
        namespace: 'test',
        resourceVersion: version,
        uid: 'unit',
        generation: 2,
      },
      spec: { replicas: count },
      status: { readyReplicas: 1, observedGeneration: 1 },
    };
  };
  const ack = new Ack(cli, scope, run),
    args = {
      context: 'demo',
      cluster_id: 'c-demo',
      namespace: 'test',
      operation: 'scale',
      name: 'demo',
      replicas: 2,
    };
  const prepared = await ack.prepare(args);
  server = 'https://other.example.com';
  await assert.rejects(ack.prepare(args), code('KUBE_ENDPOINT_MISMATCH'));
  server = endpoint;
  version = '2';
  await assert.rejects(
    ack.apply({ args, prepared }, async () => {}),
    code('TARGET_CHANGED'),
  );
  assert.equal(patches, 0);
  version = '1';
  const r = await ack.apply({ args, prepared }, async () => {});
  assert.equal(r.verification, 'spec_verified');
  assert.equal(r.rollout_complete, false);
});
test('OSS batch expands only exact files, streams them, stops on ambiguous upload and reports unattempted items', async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'oss-batch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'sample'), { mode: 0o700 });
  for (const k of ['one', 'two', 'three']) await writeFile(join(root, 'sample', k), 'abc');
  let calls = 0;
  const remote = new Set();
  const cli = {
    oss: async (s, args, w) => {
      const k = args[args.indexOf('--key') + 1];
      if (w) {
        calls++;
        if (calls === 2) throw new Problem('MUTATION_OUTCOME_UNKNOWN');
        remote.add(k);
        return {};
      }
      if (!remote.has(k)) throw new Problem('NO_OBJECT');
      return { Header: { Etag: ['900150983cd24fb0d6963f7d28e17f72'], 'Content-Length': ['3'] } };
    },
  };
  const b = new OssBatch(cli, scope, root);
  const prepared = await b.plan({
    bucket: 'demo-bucket',
    operation: 'upload',
    folder: 'sample',
    prefix: 'demo/',
  });
  assert.equal(prepared.items.length, 3);
  assert.equal(calls, 0);
  await writeFile(join(root, 'sample', 'extra'), 'abc');
  const r = await b.apply({ prepared }, async () => {});
  assert.equal(r.complete, false);
  assert.equal(r.unattempted, 1);
  assert.equal(calls, 2);
  assert.equal(r.results[1].error, 'MUTATION_OUTCOME_UNKNOWN');
  await assert.rejects(
    b.plan({
      bucket: 'demo-bucket',
      operation: 'upload',
      files: [{ key: 'file', filename: '../test' }],
    }),
  );
});

test('conditional OpenAPI route fails closed unless an exact preflight succeeds first', async () => {
  const b = fake(() => ({ RequestId: 'example', Description: 'observed', AccessKeySecret: 'hidden' }));
  const command = Object.keys(native).find(
    (c) => native[c].conditional && !native[c].parameters.some((p) => p.required),
  );
  assert(command);
  const a = { ...scope, command, parameters: {}, result_fields: ['Description', 'AccessKeySecret'] };
  b.cli.preflight = async () => {
    throw new Problem('PREFLIGHT_FAILED');
  };
  await assert.rejects(b.call('call_aliyun_openapi', a), code('PREFLIGHT_FAILED'));
  assert.equal(b.requests.length, 0);
  await assert.rejects(b.call('call_aliyun_openapi', { ...a, dry_run: false }));
  b.cli.preflight = async () => ({ compiled: true });
  const p = await b.call('call_aliyun_openapi', a);
  assert(p.conditional && p.risk === 'high' && !p.submitted);
  const receipt = await b.call('write_aliyun_command', yes(p));
  assert.equal(receipt.rows[0].Description, 'observed');
  assert(!JSON.stringify(receipt).includes('hidden'));
  assert.equal(b.requests.length, 1);
});
test('versioned replacement is bound to exact previous version and requires active versioning', async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'oss-version-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'demo.csv'), 'abc');
  let current = 'v1',
    enabled = false;
  const cli = {
    oss: async (s, args, w) => {
      if (w) {
        assert(!args.includes('--forbid-overwrite'));
        current = 'v2';
        return {};
      }
      if (args[1] === 'get-bucket-versioning') return { Status: enabled ? 'Enabled' : 'Suspended' };
      return {
        Header: {
          Etag: ['900150983cd24fb0d6963f7d28e17f72'],
          'Content-Length': ['3'],
          'X-Oss-Version-Id': [current],
        },
      };
    },
  };
  const x = new OssTransfer(cli, scope, root);
  const args = {
    operation: 'upload',
    key: 'sample.csv',
    filename: 'demo.csv',
    bucket: 'example-bucket',
    replace_version: 'v1',
  };
  await assert.rejects(x.prepare(args), code('UNVERSIONED_OVERWRITE'));
  enabled = true;
  const prepared = await x.prepare(args);
  current = 'v3';
  await assert.rejects(
    x.apply({ args, prepared }, async () => {}),
    code('UNVERSIONED_OVERWRITE'),
  );
  current = 'v1';
  const result = await x.apply({ args, prepared }, async () => {});
  assert.equal(result.verification, 'verified');
});
