import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { Bridge } from '../mcp/bridge.mjs';
import { coverage, compile, discover, entries, Problem, schemaFor } from '../mcp/catalog.mjs';
import { reads, writes } from '../mcp/policy.mjs';
import { parseBusiness, cliProblem, identityOf } from '../mcp/runtime.mjs';
import { clean, present } from '../mcp/results.mjs';
import { tools } from '../mcp/tools.mjs';
const scope = { profile: 'demo', region: 'cn-hangzhou' };
const change = {
  ...scope,
  command: 'ecs ModifyInstanceAttribute',
  parameters: { InstanceId: 'i-test', InstanceName: 'demo-app' },
};
const make = (override = {}) => {
  const calls = [];
  const cli = {
    calls,
    profiles: async () => [
      { ...scope, binding: 'sample', site: 'CN', mode: 'OAuth', active: true, configured: true },
    ],
    executable: async () => true,
    identity: async () => ({ verified: true, identity_type: 'RAMUser' }),
    async request(s, cmd, argv, write) {
      calls.push({ s, cmd, argv, write });
      return { TotalCount: 0 };
    },
    ...override,
  };
  return new Bridge(cli);
};
const expectCode = (code) => (e) => e.code === code;
test('manifest, schema, executable lists and protocol are consistent', () => {
  const manifest = JSON.parse(readFileSync('.codex-plugin/plugin.json'));
  assert.equal(manifest.version, JSON.parse(readFileSync('package.json')).version);
  assert.equal(new Set(tools.map((x) => x.name)).size, tools.length);
  assert.equal(tools.find((x) => x.name === 'write_aliyun_command').annotations.readOnlyHint, false);
  assert.equal(coverage.commands, entries.size);
  assert.equal(coverage.reads + coverage.writes + coverage.catalog_only, entries.size);
  for (const c of [...reads, ...writes.keys()])
    assert.ok(!entries.get(c).deprecated && Array.isArray(schemaFor(c)));
  for (const rule of writes.values()) assert.ok(reads.has(rule.read));
});
test('discovery is offline, supports Chinese search, separates extension and catalog-only operations', () => {
  const q = discover({ mode: 'read', product: 'ecs', query: '实例', limit: 1 });
  assert.equal(q.next_offset, 1);
  assert.equal(q.items[0].mode, 'read');
  assert.equal(
    discover({ query: 'ossutil', kind: 'extensions' }).items.some((x) => x.name === 'ossutil'),
    true,
  );
  assert.equal(entries.get('ecs DeleteInstance').mode, 'write');
  assert.equal(entries.get('ecs DeleteInstance').risk, 'high');
  assert.equal(entries.get('sts AssumeRole').mode, 'catalog');
});
test('no injected command, file reference, secret, global flag or hidden effect', async () => {
  const b = make();
  for (const cmd of [
    'sts AssumeRole',
    'ecs StartInstance',
    'ram ListAccessKeys',
    'sls GetApiKey',
    'ecs ModifyInstanceAttribute',
    'ecs DescribeInstances --debug',
  ])
    await assert.rejects(
      b.call('read_aliyun_command', { command: cmd }),
      expectCode('READ_NOT_ALLOWED'),
    );
  for (const parameters of [
    { InstanceName: '--profile' },
    { InstanceName: '@/tmp/example' },
    { region: 'cn-other' },
    { PageSize: 0 },
    { PageSize: '2' },
    { PageSize: 1000 },
    { NextToken: 'x' },
    { endpoint: 'a' },
    { RegionId: 'cn-test' },
    { '--force': true },
    { Tag: [{ Key: 'foo', Value: '@file' }] },
    JSON.parse('{"__proto__":"foo"}'),
  ]) {
    await assert.rejects(
      b.call('read_aliyun_command', { command: 'ecs DescribeInstances', parameters }),
    );
  }
  await assert.rejects(
    b.call('read_aliyun_command', { command: 'ecs DescribeInstances', args: ['--profile', 'test'] }),
  );
  await assert.rejects(
    b.call('read_aliyun_command', {
      command: 'cs DescribeClustersV1',
      parameters: { profile: 'other' },
    }),
  );
  assert.equal(b.cli.calls.length, 0);
});
test('regions, required fields, hosts, paths and histogram windows are checked locally', () => {
  assert.throws(() =>
    compile('sls GetLogStore', { project: 'test.example.net', logstore: 'abc' }, scope.region),
  );
  assert.throws(() => compile('sls GetLogStore', { project: 'abc', logstore: '../abc' }, scope.region));
  assert.throws(() =>
    compile('sls GetHistograms', { project: 'abc', logstore: 'test', from: 1, to: 90000 }, scope.region),
  );
  assert.throws(() =>
    compile(
      'sls GetHistograms',
      { project: 'abc', logstore: 'test', query: 'x | foo', from: 1, to: 100 },
      scope.region,
    ),
  );
  assert.throws(() => compile('ecs DescribeInstanceAttribute', {}, scope.region));
  const args = compile('ecs DescribeInstances', { Tag: [{ Key: 'env', Value: 'prod' }] }, scope.region);
  assert.ok(args.includes('--RegionId') && args.includes('--Tag.1.Value'));
});
test('configured profile is explicit, denied and unavailable never become zero', async () => {
  const b = make({
    async request(s, cmd) {
      if (cmd.startsWith('vpc ')) throw new Problem('ACCESS_DENIED', '');
      return cmd.startsWith('ecs ') ? { TotalCount: 0 } : {};
    },
  });
  const r = await b.call('check_aliyun_access', { ...scope, products: ['ecs', 'vpc', 'cms'] });
  assert.deepEqual(
    r.results.map((x) => x.status),
    ['allowed', 'denied', 'unverified'],
  );
  assert.equal(r.results[0].total, 0);
  await assert.rejects(
    b.call('get_aliyun_status', { verify: true, profile: 'unknown' }),
    expectCode('LOGIN_REQUIRED'),
  );
  assert.throws(
    () => parseBusiness({ Success: false, Message: 'not authorized' }),
    expectCode('ACCESS_DENIED'),
  );
  assert.equal(cliProblem('unknown endpoint for region').code, 'REGION_UNSUPPORTED');
});
test('credential fields and tag secrets are stripped, identity is masked', () => {
  const data = clean({
    password: 'p',
    access_key_secret: 'x',
    items: [{ Authorization: 'code' }, { Key: 'client_secret', Value: 'private' }],
    DownloadUrl: 'test',
    Description: 'token=sample',
    Foo: 'https://example.com/abc?query=1',
  });
  for (const val of ['private"', 'code', 'sample', 'query=', 'client_secret', 'password', 'access_key'])
    assert.ok(!JSON.stringify(data).includes(val));
  const id = identityOf({
    AccountId: '123456789',
    PrincipalId: 'sample_principal',
    IdentityType: 'RAMUser',
  });
  assert.equal(id.account_hint, '***6789');
  assert.ok(!JSON.stringify(id).includes('sample_principal'));
});
test('field selection is bounded and pagination uses a scoped one-use opaque cursor', async () => {
  let calls = 0;
  const b = make({
    async request(s, c, argv) {
      if (++calls === 1)
        return { NextToken: 'opaque123', Instances: { Instance: [{ Status: 'Running', Extra: true }] } };
      assert.ok(argv.includes('opaque123'));
      return { TotalCount: 0 };
    },
  });
  const r = await b.call('read_aliyun_command', {
    ...scope,
    command: 'ecs DescribeInstances',
    fields: ['Status'],
  });
  assert.deepEqual(r.rows, [{ Status: 'Running' }]);
  assert.ok(!JSON.stringify(r).includes('opaque123'));
  await assert.rejects(b.call('read_aliyun_command', { cursor: r.next_cursor, profile: 'other' }));
  await b.call('read_aliyun_command', { cursor: r.next_cursor });
  await assert.rejects(
    b.call('read_aliyun_command', { cursor: r.next_cursor }),
    expectCode('EXPIRED_TICKET'),
  );
  assert.equal(
    present({ TotalRecordCount: 6, PageNumber: 1, PageRecordCount: 1 }, {}, 'summary').stats.has_more,
    true,
  );
});
test('preview is local and limited to harmless fields and one target', async () => {
  const b = make();
  const d = await b.call('describe_aliyun_command', { command: change.command });
  assert.deepEqual(d.parameters.items.map((p) => p.name).sort(), [
    'Description',
    'InstanceId',
    'InstanceName',
  ]);
  for (const parameters of [
    { InstanceId: 'i-test', Password: 'bad' },
    { InstanceId: 'a,b', Description: 'test' },
    { InstanceId: 'i-test' },
    { InstanceId: 'i-test', Description: 'token=demo' },
    { InstanceId: 'i-test', InstanceName: '--yes' },
  ])
    await assert.rejects(b.call('preview_aliyun_change', { ...change, parameters }));
  await assert.rejects(b.call('preview_aliyun_change', { ...change, command: 'ecs RebootInstance' }));
  const p = await b.call('preview_aliyun_change', change);
  assert.equal(p.submitted, false);
  await assert.rejects(b.call('write_aliyun_command', { preview_id: p.preview_id, confirmed: false }));
  await assert.rejects(
    b.call('write_aliyun_command', { preview_id: p.preview_id, confirmed: true, parameters: {} }),
  );
  assert.equal(b.cli.calls.length, 0);
});
test('profile replacement, mismatched target or expired preview halts before write', async () => {
  for (const reason of ['profile', 'resource', 'expiry']) {
    const b = make();
    const { preview_id } = await b.call('preview_aliyun_change', change);
    if (reason === 'profile')
      b.cli.profiles = async () => [{ ...scope, binding: 'other', configured: true }];
    if (reason === 'expiry') b.changes.items.get(preview_id).until = Date.now() - 1;
    await assert.rejects(b.call('write_aliyun_command', { preview_id, confirmed: true }));
    assert.equal(
      b.cli.calls.some((c) => c.write),
      false,
    );
  }
});
test('all name and description policies verify exact fields before reporting success, no replay', async () => {
  for (const [command, rule] of writes) {
    let submitted = 0;
    const id = 'demo123';
    const params = { [rule.id]: id, [rule.fields[0]]: 'after' };
    const b = make({
      async request(s, c, args, write) {
        if (write) {
          assert.equal(c, command);
          submitted++;
          return {};
        }
        assert.equal(c, rule.read);
        const resource = { [rule.id]: id, [rule.fields[0]]: submitted ? 'after' : 'before' };
        return c.startsWith('rds') ? { Items: { DBInstanceAttribute: [resource] } } : resource;
      },
    });
    const { preview_id } = await b.call('preview_aliyun_change', {
      ...scope,
      command,
      parameters: params,
    });
    const result = await b.call('write_aliyun_command', { preview_id, confirmed: true });
    assert.equal(result.verification, 'verified');
    assert.equal(submitted, 1);
    await assert.rejects(
      b.call('write_aliyun_command', { preview_id, confirmed: true }),
      expectCode('EXPIRED_TICKET'),
    );
  }
});
test('identical state, ambiguous mutation, read-back mismatch and failed follow-up are distinct', async () => {
  for (const state of ['already_matches', 'error', 'read_back_mismatch', 'read_back_required']) {
    let writeCount = 0;
    const b = make({
      async request(s, c, args, write) {
        if (write) {
          writeCount++;
          if (state === 'error') throw Error('timeout');
          return {};
        }
        if (writeCount && state === 'read_back_required') throw Error('read failed');
        return { InstanceId: 'i-test', InstanceName: state === 'already_matches' ? 'demo-app' : 'old' };
      },
    });
    const { preview_id } = await b.call('preview_aliyun_change', change);
    const x = b.call('write_aliyun_command', { preview_id, confirmed: true });
    if (state === 'error') await assert.rejects(x, expectCode('MUTATION_OUTCOME_UNKNOWN'));
    else assert.equal((await x).verification, state);
    assert.equal(writeCount, state === 'already_matches' ? 0 : 1);
  }
});
test('existing OAuth profile is reused, login flow isolates transient URLs and cancellation', async () => {
  const b = make();
  assert.equal((await b.call('connect_aliyun', { ...scope, site: 'CN' })).reused, true);
  await assert.rejects(
    b.call('connect_aliyun', { ...scope, site: 'INTL' }),
    expectCode('SITE_MISMATCH'),
  );
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => true,
  });
  b.cli.login = async () => child;
  const s = await b.call('connect_aliyun', { ...scope, site: 'CN', reauthorize: true });
  child.stdout.write('OAuth Site Type (CN: 0 or INTL: 1, default: CN): ');
  assert.equal(child.stdin.read().toString(), '0\n');
  child.stdout.write('SignIn url: https://example.org/test?sensitive=1\n');
  const args = { session_id: s.session_id };
  const progress = await b.call('get_aliyun_connection', args);
  assert.equal(progress.state, 'awaiting_browser');
  assert.ok(!JSON.stringify(progress).includes('sensitive'));
  assert.equal((await b.call('cancel_aliyun_connection', args)).state, 'cancelled');
  child.emit('close', 0);
  assert.equal((await b.call('get_aliyun_connection', args)).state, 'cancelled');
});
