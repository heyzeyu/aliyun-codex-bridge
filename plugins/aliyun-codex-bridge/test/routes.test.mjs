import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, stat, chmod, symlink, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Bridge } from '../mcp/bridge.mjs';
import { compile, coverage, describe, entries } from '../mcp/catalog.mjs';
import { native } from '../mcp/policy.mjs';
import { endpointArgs, endpointInfo } from '../mcp/endpoints.mjs';
import { nativeArgs, parseDry, dryArgs } from '../mcp/native-input.mjs';
import { readLocal, prepareLocal, isolateInput } from '../mcp/local-input.mjs';
import { terminalTarget } from '../mcp/terminal.mjs';
import { AliyunCLI } from '../mcp/runtime.mjs';
const region = 'cn-hangzhou',
  scope = { profile: 'demo', region };
const fake = () => ({
  profiles: async () => [{ ...scope, binding: 'same', active: true, configured: true }],
  identity: async () => ({ verified: true, principal_ref: 'profile-a' }),
});
test('coverage separates verified local forms, conditional, unverified, help and regular routes', async () => {
  assert.equal(
    coverage.reads +
      coverage.writes +
      coverage.reference +
      coverage.local_verified +
      coverage.local_unverified +
      coverage.conditional,
    coverage.commands,
  );
  assert(coverage.local_verified > 1400);
  const b = new Bridge(fake());
  for (const [key, total] of [
    ['read', coverage.reads],
    ['confirm', coverage.writes],
    ['local', coverage.local_verified],
  ]) {
    const result = await b.call('discover_aliyun_commands', {
      execution: key,
      availability: 'verified',
      limit: 2,
    });
    assert.equal(result.total, total);
    assert(result.items.every((x) => x.execution === key));
  }
  for (const [status, total] of [
    ['manual_review', coverage.local_unverified],
    ['conditional', coverage.conditional],
    ['reference', coverage.reference],
  ]) {
    assert.equal((await b.call('discover_aliyun_commands', { availability: status })).total, total);
  }
  for (const [k, v] of Object.entries(native)) {
    if (v.route === 'terminal') {
      assert(v.conditional || v.local_check);
      const target = terminalTarget({ command: k });
      assert(Array.isArray(target.local_required));
      assert(target.local_guidance);
      if (v.local_check === 'compiled') assert(target.local_verified_region);
    }
    if (v.route === 'reference') assert.throws(() => terminalTarget({ command: k }));
  }
  assert.equal((await describe({ command: 'sls GetLogs' })).replacement_tool, 'query_aliyun_logs');
});
test('workspace header and business flags are scoped, exactly forwarded and verified', () => {
  const command = 'ververica ListJobs',
    p = { workspace: 'ws-demo', namespace: 'demo', deploymentId: 'job' };
  assert.equal(entries.get(command).mode, 'read');
  const args = compile(command, p, region);
  assert.equal(args[args.indexOf('--header') + 1], 'workspace=ws-demo');
  for (const workspace of [
    '-a',
    'a=b',
    'x\nOther',
    '@x',
    '../../foo',
    'a b',
    'a,Authorization=x',
    '<id>',
    {},
    5,
  ])
    assert.throws(() => compile(command, { ...p, workspace }, region));
  for (const k of ['--header', 'header', 'Authorization', 'Host', 'endpoint', 'profile'])
    assert.throws(() => compile(command, { ...p, [k]: 'x' }, region));
  const raw =
    'Style: ROA\nMethod: GET\nEndpoint: ververica.cn-hangzhou.aliyuncs.com\nPathname: /api/v2/namespaces/demo/jobs\nHeaders:\n';
  assert.throws(() => parseDry(raw, native[command], command, region, args));
  assert(parseDry(raw + '  workspace: ws-demo\n', native[command], command, region, args).compiled);
  const action = 'polardb CreateDBClusterEndpoint',
    params = { DBClusterId: 'pc-demo', EndpointType: 'Custom' };
  assert(compile(action, params, region).includes('--EndpointType'));
  for (const k of ['--endpoint-type', 'endpointType', 'endpoint', 'Version', 'cli-dry-run'])
    assert.throws(() => compile(action, { ...params, [k]: 'demo' }, region));
  const slb = compile(
    'slb CreateRules',
    { DryRun: true, ListenerPort: 80, LoadBalancerId: 'lb-demo', RuleList: [{ Domain: 'example.com' }] },
    region,
  );
  assert(slb.includes('--DryRun') && !slb.includes('--cli-dry-run'));
});
test('ESA business scope is explicit and separate from the transport region', async () => {
  const cmd = 'esa UpdateIPv6';
  const params = { Enable: 'on', SiteId: 1 };
  assert((await describe({ command: cmd })).required.includes('Region'));
  assert.throws(() => compile(cmd, params, region));
  const argv = compile(cmd, { ...params, Region: 'cn.cn' }, region);
  assert.equal(argv[argv.indexOf('--Region') + 1], 'cn.cn');
  assert.throws(() => compile(cmd, { ...params, Region: region }, region));
});
test('fixed endpoints are shared by dry run and request and verified on return', async () => {
  const cmd = 'bailianvoicebot CreateApplication',
    reg = 'cn-beijing',
    d = native[cmd];
  assert.deepEqual(endpointInfo('bailianvoicebot', d.version).regions, [reg]);
  assert.throws(() => endpointInfo('bailianvoicebot', 'unknown'));
  assert.throws(() => endpointArgs(cmd, 'other-region'));
  const args = compile(cmd, { BusinessUnitId: 'demo', Name: 'test' }, reg);
  const dry = dryArgs(cmd, reg, args);
  const cli = new AliyunCLI();
  let captured;
  cli.invoke = async (v) => {
    captured = v;
    return { Success: true };
  };
  await cli.request({ ...scope, region: reg }, cmd, args, true);
  const endpoint = 'bailianvoicebot.cn-beijing.aliyuncs.com';
  for (const v of [dry, captured]) assert.equal(v[v.indexOf('--endpoint') + 1], endpoint);
  assert(!captured.includes('--cli-dry-run'));
  const text =
    'Style: RPC\nMethod: ' +
    d.method +
    '\nAction: CreateApplication\nVersion: ' +
    d.version +
    '\nEndpoint: ';
  assert.throws(() => parseDry(text + 'other.aliyuncs.com', d, cmd, reg, args));
  assert.equal(parseDry(text + endpoint, d, cmd, reg, args).endpoint, endpoint);
});
test('nested schemas, tags and database endpoints accept business input only', async () => {
  const cmd = 'ecs TagResources',
    params = { ResourceId: ['i-demo'], ResourceType: 'instance', Tag: [{ Key: 'env', Value: 'demo' }] };
  const v = compile(cmd, params, region);
  assert(v.includes('--Tag.1.Value') && v.includes('--Tag.1.Key'));
  for (const bad of [
    { Key: 'x' },
    { Key: 'x', Value: 'y', invalid: 1 },
    { Key: 'secret', Value: 'x' },
    'text',
  ])
    assert.throws(() => compile(cmd, { ...params, Tag: [bad] }, region));
  const s = await describe({ command: 'polardb CreateDBNodes' });
  assert(s.parameters.items.find((p) => p.name === 'DBNode').members.some((m) => m.name === 'ZoneId'));
  assert(
    compile(
      'polardb CreateDBNodes',
      { DBClusterId: 'pc-demo', DBNode: [{ TargetClass: 'demo', ZoneId: 'cn-hangzhou-i' }] },
      region,
    ).includes('--DBNode.1.TargetClass'),
  );
  const dns = 'rds ModifyDBInstanceConnectionString',
    p = {
      DBInstanceId: 'rm-example',
      ConnectionStringPrefix: 'demo',
      CurrentConnectionString: 'demo.rds.aliyuncs.com',
      Port: '3306',
    };
  if (native[dns].parameters.find((p) => p.name === 'Port').type === 'int') p.Port = 3306;
  assert(compile(dns, p, region).includes('--CurrentConnectionString'));
  for (const bad of [
    'mysql://host',
    'host:3306',
    'abc@demo.aliyuncs.com',
    'evil.example',
    'demo.aliyuncs.com/a',
  ])
    assert.throws(() => compile(dns, { ...p, CurrentConnectionString: bad }, region));
});
test('idempotency values are generated per preview, hidden and reused once on apply', async () => {
  const command = 'rds CreateAuditLogExport',
    parameters = {
      DBInstanceId: 'rm-example',
      StartTime: '2026-01-01T00:00:00Z',
      EndTime: '2026-01-01T00:10:00Z',
    };
  const info = await describe({ command });
  assert(
    !info.required.includes('ClientToken') &&
      !info.parameters.items.some((x) => x.name === 'ClientToken'),
  );
  assert.deepEqual(info.generated_fields, ['ClientToken']);
  assert.throws(() => compile(command, { ...parameters, ClientToken: 'user' }, region));
  const calls = [];
  const observe = (argv) => calls.push(argv[argv.indexOf('--ClientToken') + 1]);
  const b = new Bridge({
    ...fake(),
    preflight: async (c, r, v) => {
      observe(v);
      return { compiled: true };
    },
    request: async (s, c, v, write) => {
      assert(write);
      observe(v);
      return { Success: true };
    },
  });
  const req = { ...scope, command, parameters };
  const pre = await b.call('call_aliyun_openapi', req);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^[\da-f-]{36}$/);
  assert(!JSON.stringify(pre).includes(calls[0]) && !pre.submitted);
  const confirm = { preview_id: pre.preview_id, confirmed: true, acknowledge_risk: pre.risk };
  const result = await b.call('write_aliyun_command', confirm);
  assert(result.submitted);
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls).size, 1);
  await assert.rejects(b.call('write_aliyun_command', confirm));
  await b.call('call_aliyun_openapi', req);
  assert.notEqual(calls[0], calls.at(-1));
  const header = nativeArgs(
    native['agentcore DeleteAgentFiles'],
    { agentId: 'demo', workspaceId: 'demo', body: { files: ['demo'] } },
    region,
  );
  assert.match(header[header.indexOf('--header') + 1], /^Idempotency-Key=[0-9a-f-]{36}$/);
});
test('manual flow binds a private snapshot, rejects symlinks and never echoes input to the model', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'local-test-')));
  const path = join(dir, 'user.json'),
    schema = [{ name: 'SecretName', required: true, type: 'string', location: 'query' }];
  try {
    await writeFile(path, JSON.stringify({ SecretName: 'demo-input' }), { mode: 0o600 });
    const data = prepareLocal(await readLocal(path), schema, region);
    await writeFile(path, '{}');
    let snapshot;
    await assert.rejects(
      isolateInput(data, async (argv) => {
        snapshot = argv[1];
        assert(!argv.join(' ').includes('demo-input'));
        assert.equal((await stat(snapshot)).mode & 0o777, 0o600);
        assert.equal(JSON.parse(await readFile(snapshot, 'utf8')).SecretName, 'demo-input');
        throw Error('simulated failure');
      }),
      /simulated failure/,
    );
    await assert.rejects(stat(snapshot));
    await symlink(path, path + '.link');
    await assert.rejects(readLocal(path + '.link'));
    await chmod(path, 0o644);
    await assert.rejects(readLocal(path));
    for (const k of [
      'endpoint',
      'profile',
      'cli-input-json',
      'header',
      'RegionId',
      'ownerId',
      'accessKeySecret',
    ]) {
      assert.throws(() => prepareLocal({ SecretName: 'x', [k]: '1' }, [...schema, { name: k }], region));
    }
    const b = new Bridge(fake());
    const args = { ...scope, command: 'kms GetSecretValue' };
    await assert.rejects(
      b.call('prepare_aliyun_terminal', { ...args, parameters: { SecretName: 'demo-input' } }),
    );
    const r = await b.call('prepare_aliyun_terminal', args);
    assert.equal(r.local_check, 'compiled');
    assert(r.local_required.some((p) => p.name === 'SecretName') && !r.submitted && r.local_only);
    assert(!JSON.stringify(r).includes('demo-input'));
    assert.equal(terminalTarget({ command: 'sls PutLogs' }).local_check, 'external_header');
    assert.throws(() => terminalTarget({ command: 'ecs RunCommand' }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
