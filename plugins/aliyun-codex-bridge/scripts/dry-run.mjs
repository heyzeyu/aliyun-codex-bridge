// Exercise the official request compiler with a temporary home, synthetic IDs and no credentials.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { schemaFor, compile, coverage } from '../mcp/catalog.mjs';
import { reads, writes, lifecycle, custom } from '../mcp/policy.mjs';
const run = promisify(execFile);
const empty = await mkdtemp(join(tmpdir(), 'aliyun-bridge-dry-'));
const env = { PATH: process.env.PATH, HOME: empty, ALIBABA_CLOUD_CLI_TELEMETRY_DISABLE: '1' };

const examples = {
  GetUserActiveTenant: {},
  ListInstances: { InstanceState: 'NORMAL', PageNumber: 1, PageSize: 10 },
  ListDatabases: { InstanceId: '12', PageNumber: 1, PageSize: 10 },
  ListTables: { DatabaseId: '44', PageNumber: 1, PageSize: 10 },
  ListColumns: { TableId: '13', Logic: false },
  ListIndexes: { TableId: '13', Logic: false },
  ExecuteScript: { DbId: '44', Logic: false, Script: 'SELECT 1 LIMIT 1' },
  ListOrders: {
    OrderResultType: 'AS_COMMITTER',
    OrderStatus: 'RUNNING',
    PluginType: 'PERM_APPLY',
    PageNumber: 1,
    PageSize: 10,
  },
  GetOrderBaseInfo: { OrderId: '99' },
  GetPermApplyOrderDetail: { OrderId: '99' },
  GetApprovalDetail: { WorkflowInstanceId: '51' },
  CreateDataCorrectOrder: {
    Comment: 'synthetic local preview',
    Param: JSON.stringify({
      SqlType: 'TEXT',
      ExecMode: 'COMMITOR',
      EstimateAffectRows: 1,
      ExecSQL: 'UPDATE example SET state=1 WHERE id=10',
      DbItemList: [{ DbId: 44, InstanceId: 12, Logic: false }],
    }),
  },
  CreateSQLReviewOrder: {
    Comment: 'synthetic local preview',
    Param: JSON.stringify({ DbId: 44, ProjectName: 'demo', AttachmentKeyList: ['example'] }),
  },
  CreateDataExportOrder: {
    Comment: 'synthetic local preview',
    PluginParam: JSON.stringify({
      DbId: 44,
      Logic: false,
      InstanceId: 12,
      AffectRows: 1,
      Classify: 'demo',
      IgnoreAffectRows: false,
      ExeSQL: 'SELECT 1 LIMIT 1',
    }),
  },
  ApproveOrder: { WorkflowInstanceId: 51, ApprovalType: 'REJECT', Comment: 'synthetic local preview' },
  CreateOrder: {
    PluginType: 'PERM_APPLY',
    RelatedUserList: '9',
    Comment: 'synthetic local preview',
    PluginParam: JSON.stringify({
      type: 'DB',
      permType: 1,
      seconds: 604800,
      resources: [{ dbId: 44, logic: false }],
    }),
  },
  GetLogsV2: {
    project: 'demo-project',
    logstore: 'demo-logs',
    body: JSON.stringify({
      from: 1735689600,
      to: 1735690200,
      query: '* | SELECT count(*) AS total LIMIT 1',
      line: 1,
      offset: 0,
      reverse: true,
    }),
  },
};
const queue = [...reads, ...writes.keys(), ...lifecycle.keys(), ...Object.keys(custom)].filter(
  (c) => !process.argv.includes('--special') || custom[c],
);
const total = queue.length;
const errors = [];
const sampleRegions = { resourcecenter: 'cn-shanghai', iacservice: 'cn-zhangjiakou' };
const sample = (p) =>
  p.type === 'float' || p.type === 'int'
    ? Number(p.constraints?.enum?.[0] ?? Math.max(Number(p.constraints?.minimum || 1), 1))
    : p.type === 'array'
      ? ['test']
      : p.type === 'bool'
        ? true
        : String(p.constraints?.enum?.[0] || '') ||
          {
            StartTime: '2026-01-01T00:00:00Z',
            EndTime: '2026-01-01T00:30:00Z',
            BillingCycle: '2026-01',
            DomainName: 'demo.example.com',
            SubDomain: 'demo.example.com',
            RecordId: '1234567',
            DBInstanceId: 'rm-example',
            InstanceId: 'i-example',
            project: 'demo-project',
            logstore: 'app',
            VpcId: 'vpc-example',
            LoadBalancerId: 'lb-example',
          }[p.name] ||
          'example';
async function worker() {
  while (queue.length) {
    const cmd = queue.shift();
    let region = sampleRegions[cmd.split(' ')[0]] ?? 'cn-hangzhou';
    for (const dest of [
      ...new Set([region, 'cn-shanghai', 'cn-beijing', 'cn-shenzhen', 'ap-southeast-1']),
    ]) {
      region = dest;
      try {
        const special = custom[cmd],
          key = cmd.split(' ')[1];
        const ps = special
          ? {
              ...(cmd.startsWith('dms-enterprise ') && key !== 'GetUserActiveTenant' ? { Tid: 1 } : {}),
              ...examples[key],
            }
          : Object.fromEntries(
              schemaFor(cmd)
                .filter(
                  (p) => p.required && !['RegionId', 'Region', 'region_id', 'regionId'].includes(p.name),
                )
                .map((p) => [p.name, sample(p)]),
            );
        if (cmd === 'sls GetHistograms')
          Object.assign(ps, { from: 1735689600, to: 1735690200, query: '*' });
        if (cmd === 'ada GetEmbodiedOperatorTask')
          ps.TaskId = 'opt_' + '0'.repeat(32);
        if (writes.has(cmd)) ps[writes.get(cmd).fields[0]] = 'demo-name';
        const args = special
          ? Object.entries(ps).flatMap(([k, v]) => ['--' + k, String(v)])
          : compile(cmd, ps, region);
        const { stdout } = await run(
          'aliyun',
          [
            ...cmd.split(' '),
            '--region',
            region,
            '--cli-ai-mode',
            '--auto-plugin-install',
            'false',
            '--retry-count',
            '0',
            '--cli-dry-run',
            ...args,
          ],
          { env, timeout: 10000 },
        );
        const byAction = stdout.match(/^Action:\s+(\S+)/m)?.[1] === cmd.split(' ')[1];
        const byPath =
          !writes.has(cmd) &&
          !lifecycle.has(cmd) &&
          /^Style:\s+ROA/m.test(stdout) &&
          /^Pathname:\s+\/[^\[\]{ }]+/m.test(stdout) &&
          /^Method:\s+GET/m.test(stdout);
        if (!(byAction || byPath) || !stdout.includes('Endpoint:'))
          throw new Error('Unexpected request preview');
        break;
      } catch (e) {
        if (/unknown endpoint for region/i.test(e.stderr || '') && region !== 'ap-southeast-1') continue;
        errors.push({
          cmd,
          error: e.code ?? e.message.slice(0, 70),
          message: (e.stderr || '').slice(0, 140),
        });
        break;
      }
    }
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
console.log({
  version: coverage.cli,
  passed: total - errors.length,
  total,
  errors: errors.slice(0, 12),
});
if (errors.length) {
  console.log(JSON.stringify(errors.map((e) => e.cmd)));
  process.exitCode = 1;
}
