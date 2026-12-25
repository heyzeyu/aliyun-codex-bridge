// Exercise the installed package over stdio. This script never sends write_aliyun_command.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const server = spawn(process.execPath, ['./mcp/server.mjs'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  stdio: ['pipe', 'pipe', 'inherit'],
});
const lines = createInterface({ input: server.stdout });
let counter = 0;
async function rpc(method, params) {
  const id = ++counter;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('MCP timeout')), 95000);
    const onClose = () => {
      clearTimeout(timer);
      reject(Error('Unexpected MCP shutdown'));
    };
    server.once('close', onClose);
    lines.once('line', (line) => {
      server.off('close', onClose);
      clearTimeout(timer);
      const d = JSON.parse(line);
      if (d.id !== id || !d.result) return reject(Error('Protocol error'));
      if (d.result.isError) return reject(new Error(JSON.parse(d.result.content[0].text).error.code));
      resolve(d.result.structuredContent ?? d.result);
    });
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}
const call = (name, args = {}) => rpc('tools/call', { name, arguments: args });
try {
  const hello = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    clientInfo: { name: 'smoke', version: '1.0' },
    capabilities: {},
  });
  server.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const { tools } = await rpc('tools/list', {});
  const status = await call('get_aliyun_status');
  const search = await call('discover_aliyun_commands', {
    product: 'ecs',
    query: 'DescribeInstances',
    mode: 'read',
  });
  assert(search.items.some((m) => m.command === 'ecs DescribeInstances'));
  const detail = await call('describe_aliyun_command', {
    command: 'ecs DescribeInstances',
    query: 'PageSize',
  });
  assert(detail.parameters.items.some((p) => p.name === 'PageSize'));
  assert.equal((await call('describe_aliyun_command', { command: 'sts AssumeRole' })).executable, false);
  console.log(
    JSON.stringify({ server: hello.serverInfo, toolCount: tools.length, coverage: status.coverage }),
  );
  if (process.argv.includes('--live')) {
    const scope = { profile: process.argv[3], region: process.argv[4] };
    assert(scope.profile && scope.region);
    const identity = await call('get_aliyun_status', { ...scope, verify: true });
    assert(identity.verified);
    console.log(JSON.stringify({ verified: true, identity_type: identity.identity_type }));
    const preview = await call('preview_aliyun_change', {
      ...scope,
      command: 'ecs ModifyInstanceAttribute',
      parameters: { InstanceId: 'i-example', Description: '仅本地预览' },
    });
    assert(preview.local_only && !preview.submitted);
    const single = await call('read_aliyun_command', {
      ...scope,
      command: 'ecs DescribeInstances',
      parameters: { PageNumber: 1, PageSize: 1 },
      view: 'summary',
    });
    console.log(JSON.stringify({ read: single.command, stats: single.stats, localPreview: true }));
    if (process.argv.includes('--check-access')) {
      const { results } = await call('check_aliyun_access', {
        ...scope,
        products: ['ecs', 'rds', 'slb', 'sls', 'cms', 'vpc', 'alidns', 'bssopenapi'],
      });
      console.log(JSON.stringify({ results }));
    }
  }
} finally {
  server.stdin.end();
  lines.close();
  server.kill('SIGTERM');
}
