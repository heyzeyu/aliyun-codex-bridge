import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Bridge } from '../mcp/bridge.mjs';
import { entries, catalog } from '../mcp/catalog.mjs';
import { tools, validate } from '../mcp/tools.mjs';
import { commandHelp, listCommands, aliases } from '../mcp/commands.mjs';
import { commandIndex, parseCall, runCommand, sessionCall } from '../scripts/cli.mjs';
const file = (f) => new URL('../' + f, import.meta.url);
const manual = readFileSync(file('skills/aliyun-cloud/COMMANDS.md'), 'utf8');
const offline = (args, input = '') =>
  spawnSync(process.execPath, [fileURLToPath(file('scripts/cli.mjs')), ...args], {
    encoding: 'utf8',
    input,
    timeout: 15000,
  });
const scope = { profile: 'demo', region: 'cn-hangzhou' };
const mock = () =>
  new Bridge({
    profiles: async () => [
      { ...scope, active: true, binding: 'test', configured: true, mode: 'OAuth', site: 'CN' },
    ],
    identity: async () => ({ verified: true, principal_ref: 'demo' }),
    preflight: async () => ({ compiled: true }),
    request: async () => {
      throw Error('Unexpected request');
    },
  });
test('each MCP tool has a unique alias, a parameter reference, a manual entry and searchable help', async () => {
  const b = mock();
  const index = await b.call('discover_aliyun_commands', { kind: 'tools' });
  assert.deepEqual(index, listCommands());
  assert.equal(index.total, tools.length);
  for (const t of tools) {
    const h = commandHelp(t.name);
    assert.equal(aliases[h.alias], t.name);
    assert.deepEqual(h.input_schema, t.inputSchema);
    assert.deepEqual(commandHelp(h.alias), h);
    const line = manual
      .split('\n')
      .find((x) => x.startsWith('| ' + String.fromCharCode(96) + h.alias + String.fromCharCode(96)));
    assert(line && line.includes(t.name), t.name);
    assert(
      h.required.every((k) => line.includes(k)),
      t.name,
    );
  }
  const d = await b.call('discover_aliyun_commands', {
    kind: 'tools',
    query: '权限',
    offset: 0,
    limit: 1,
  });
  assert.equal(d.items.length, 1);
  assert(d.next_offset);
  await assert.rejects(b.call('discover_aliyun_commands', { kind: 'tools', execution: 'read' }));
});
test('the full API index is exhaustive, tab-safe and reflects the actual execution policy', () => {
  const rows = commandIndex('--all').split('\n').slice(1);
  assert.equal(rows.length, entries.size);
  const seen = new Set();
  for (const row of rows) {
    const cols = row.split('\t');
    assert.equal(cols.length, 8);
    const [product, api, version, execution, availability, alias, tool] = cols;
    const cmd = product + ' ' + api;
    const entry = entries.get(cmd);
    assert.equal(entry.version, version);
    assert.equal(entry.availability, availability);
    assert.equal(execution, entry.execution ?? '');
    assert.equal(aliases[alias], tool);
    if (entry.availability === 'reference') assert.equal(alias, 'describe');
    if (entry.tool) assert.equal(tool, entry.tool);
    seen.add(cmd);
  }
  assert.equal(seen.size, entries.size);
  assert.equal(
    commandIndex('rds').split('\n').length - 1,
    catalog.products.find((p) => p.code === 'rds').commands.length,
  );
  assert.throws(() => commandIndex('unlisted'));
});
test('API detail suggests the correct command without enabling shortcuts past workflows', async () => {
  const b = mock();
  for (const [cmd, expected, required] of [
    ['rds DescribeDatabases', 'read', '--parameters'],
    ['dms-enterprise ListDatabases', 'dms', '--instance-id'],
    ['dms-enterprise ExecuteScript', 'sql', '--database-id'],
    ['dms-enterprise CreateOrder', 'permission-preview', '--days'],
    ['sls GetLogsV2', 'logs', '--logstore'],
    ['ecs TagResources', 'preview', '--parameters'],
    ['kms GetSecretValue', 'terminal', '--profile'],
    ['sls PutLogs', undefined],
    ['sls GetLogs', undefined],
    ['ecs RunCommand', undefined],
  ]) {
    const record = await runCommand(b, ['describe', ...cmd.split(' ')]);
    const hint = record.command_line;
    assert.equal(hint.alias, expected, cmd);
    if (required) assert(hint.required_options.includes(required));
    else assert.equal(hint.usage, undefined);
  }
});
test('guide examples parse with the actual schemas, without issuing a request', () => {
  const examples = manual.split('\n').filter((s) => s.startsWith('node scripts/cli.mjs '));
  assert(examples.length >= 19);
  for (const example of examples) {
    const argv = example
      .slice('node scripts/cli.mjs '.length)
      .replaceAll('"$P"', 'demo')
      .replaceAll('"$R"', 'cn-hangzhou')
      .match(/'[^']*'|\S+/g)
      .map((s) => s.replace(/^'|'$/g, ''));
    if (['--help', 'help', 'manual', 'tools'].includes(argv[0])) continue;
    const req = parseCall(argv);
    validate(req.tool, req.args);
  }
});
test('flags are schema-bound and never passed through to a shell', async () => {
  const result = parseCall([
    'read',
    'ecs',
    'DescribeInstances',
    '--parameters',
    '{"PageSize":10}',
    '--fields',
    '["InstanceId"]',
  ]);
  assert.deepEqual(result.args, {
    command: 'ecs DescribeInstances',
    parameters: { PageSize: 10 },
    fields: ['InstanceId'],
  });
  const req = parseCall(['dms', '--kind', 'instances', '--page-size', '2']);
  assert.equal(req.args.page_size, 2);
  assert.equal(parseCall(['status', '--verify', 'false']).args.verify, false);
  for (const argv of [
    ['--help', 'x'],
    ['constructor'],
    ['read', '--endpoint', 'x'],
    ['read', '--profile', 'a', '--profile', 'b'],
    ['read', 'ec', 'Describe', '--command', 'x'],
    ['status', '--verify', 'yes'],
    ['dms', '--page-size', '1.5'],
    ['tools', '--kind', 'products'],
    ['dms', '--json', '[]'],
    ['apply'],
    ['write_aliyun_command'],
    ['read', '--cursor', 'unknown'],
    ['login'],
    ['read', '--json', '{}', '--view', 'data'],
  ])
    assert.throws(() => parseCall(argv));
  await assert.rejects(
    runCommand(mock(), ['read', 'ecs', 'DeleteInstance', '--parameters', '{"InstanceId":"i-demo"}']),
  );
  await assert.rejects(runCommand(mock(), ['read', 'dms-enterprise', 'ExecuteScript']));
});
test('session preserves login, read cursors and single-use confirmation bound to the same target', async () => {
  const b = mock();
  const login = await sessionCall(b, 'login ' + JSON.stringify({ ...scope, site: 'CN' }));
  assert(login.verified && login.reused);
  let writes = 0,
    reads = 0;
  b.cli.request = async (s, cmd, args, write) => {
    if (write) {
      writes++;
      assert.equal(cmd, 'cdn RefreshObjectCaches');
      return { RefreshTaskId: '123', Token: 'hidden' };
    }
    reads++;
    if (reads === 2) assert(args.includes('page2'));
    return { pipelines: [{ pipelineName: 'test' }], nextToken: reads === 1 ? 'page2' : '' };
  };
  const q = {
    ...scope,
    command: 'devops ListPipelines',
    parameters: { organizationId: 'demo', nextToken: '0', maxResults: 1 },
    fields: ['pipelineName'],
  };
  const first = await sessionCall(b, 'read ' + JSON.stringify(q));
  const next = 'read ' + JSON.stringify({ cursor: first.next_cursor });
  await sessionCall(b, next);
  await assert.rejects(sessionCall(b, next));
  assert.equal(reads, 2);
  const params = {
    ...scope,
    command: 'cdn RefreshObjectCaches',
    parameters: { ObjectPath: 'https://cdn.example.com/item' },
  };
  const pre = await sessionCall(b, 'openapi ' + JSON.stringify(params));
  assert(pre.preview_id && !pre.submitted);
  assert.equal(writes, 0);
  const apply =
    'apply ' +
    JSON.stringify({ preview_id: pre.preview_id, confirmed: true, acknowledge_risk: pre.risk });
  await assert.rejects(sessionCall(mock(), apply));
  const receipt = await sessionCall(b, apply);
  assert(receipt.submitted && !JSON.stringify(receipt).includes('hidden'));
  await assert.rejects(sessionCall(b, apply));
  assert.equal(writes, 1);
  const preview = await runCommand(b, ['preview', '--json', JSON.stringify(params)]);
  assert(preview.cli_note && !preview.submitted);
});
test('CLI entry point accepts JSON on stdin, prints useful help and suppresses raw errors', () => {
  const help = offline(['--help']);
  assert.equal(help.status, 0);
  assert(help.stdout.includes('scripts/cli.mjs'));
  const raw = offline(['search', '--json', '-'], '{"product":"rds","query":"DescribeDatabases"}');
  assert.equal(raw.status, 0);
  assert(JSON.parse(raw.stdout).items.some((c) => c.command === 'rds DescribeDatabases'));
  const err = offline(['read', '--json', '-'], '{sensitive-value');
  assert.notEqual(err.status, 0);
  assert.equal(JSON.parse(err.stderr).error.code, 'BAD_JSON');
  assert(!err.stderr.includes('sensitive-value'));
  assert.equal(JSON.parse(offline(['session']).stderr).error.code, 'TTY_REQUIRED');
  const text = offline(['manual']);
  assert.equal(text.stdout.trim(), manual.trim());
});
