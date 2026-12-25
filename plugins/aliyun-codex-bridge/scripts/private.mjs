// This program runs in a separate user-controlled TTY. No stdout, JSON or
// credentials flow back to the MCP server.
import { createInterface } from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { readLocal, prepareLocal, isolateInput } from '../mcp/local-input.mjs';
import { endpointArgs } from '../mcp/endpoints.mjs';
import { entries } from '../mcp/catalog.mjs';
import { AliyunCLI, select } from '../mcp/runtime.mjs';
import { terminalTarget, accountBinding } from '../mcp/terminal.mjs';
import { check } from '../mcp/problem.mjs';
const [profile, region, kind, name, binding] = process.argv.slice(2);
const cli = new AliyunCLI();
async function guard() {
  const list = await cli.profiles();
  select(list, profile, region);
  check(accountBinding(list.find((p) => p.profile === profile).binding) === binding);
}
async function main() {
  check(process.stdin.isTTY && process.stdout.isTTY && ['api', 'extension'].includes(kind));
  const route = terminalTarget(kind === 'api' ? { command: name } : { extension: name });
  await guard();
  const bin = await cli.executable();
  const base = [
    '--profile',
    profile,
    '--region',
    region,
    '--auto-plugin-install',
    'false',
    '--retry-count',
    '0',
    ...name.split(' '),
    ...(kind === 'api' ? endpointArgs(name, region) : []),
  ];
  const call = (args) =>
    spawnSync(bin, [...base, ...args], {
      stdio: 'inherit',
      shell: false,
      env: {
        HOME: homedir(),
        PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
        ALIBABA_CLOUD_CLI_TELEMETRY_DISABLE: '1',
      },
    }).status;
  const title = profile + ' / ' + region + ' / ' + name;
  console.log('本机人工操作 · ' + title);
  console.log('请自行核对操作影响。不要将私密参数、输出或回调地址粘贴到对话中。');
  check(call(['--help']) === 0);
  if (['external_header', 'cli_conflict'].includes(route.local_check)) {
    console.log(
      '该接口需要产品专用请求头或与 CLI 冲突的参数。请在官方产品控制台处理，不要把凭据放入命令行。',
    );
    return;
  }
  const tty = createInterface({ input: process.stdin, output: process.stdout });
  try {
    let extra = [],
      prepared,
      info;
    if (kind === 'api') {
      const path = (
        await tty.question('已核对的 CLI 参数 JSON 绝对路径（无参数留空，文件须仅本人可读）> ')
      ).trim();
      const help = await cli.help(entries.get(name));
      const obj = await readLocal(path);
      prepared = prepareLocal(obj, help.parameterSets.camel, region);
      const operation = help.api.operation;
      check(operation.protocol === 'HTTPS');
      info = { version: operation.apiVersion, style: operation.apiStyle, method: operation.method };
      console.log('已读取请求字段', Object.keys(obj));
      await isolateInput(prepared, (args) => cli.preflight(name, region, args, info));
      console.log('本机参数预演通过。请核对刚才文件中的目标与取值。');
    } else {
      const line = await tty.question('请在本机输入扩展的非敏感参数 JSON 数组，直接回车退出 > ');
      if (!line.trim()) return;
      extra = JSON.parse(line);
      check(
        Array.isArray(extra) &&
          extra.length > 0 &&
          extra.length <= 50 &&
          extra.every(
            (x) =>
              typeof x === 'string' &&
              x.length < 1024 &&
              !/[\x00-\x1f]|^-(?:p|i|k|t|e|c)$|^--(?:profile|region|access-key|endpoint|config|token|password|secret|debug|skip|force|yes|auto-plugin|process-command)/i.test(
                x,
              ),
          ),
      );
    }
    const confirmation = await tty.question(
      '仅在确认账号、地域、目标、费用与影响后，输入 YES ' + name + ' 执行，其他输入退出 > ',
    );
    if (confirmation !== 'YES ' + name) return;
    await guard();
    const result = prepared
      ? await isolateInput(prepared, async (args) => {
          await cli.preflight(name, region, args, info);
          await guard();
          return call(args);
        })
      : call(extra);
    console.log('本机 CLI 退出码', result, '请回读核对，结果不明时不要重放。');
  } finally {
    tty.close();
  }
}
main().catch(() => {
  console.error('未能确认操作。请核对本机登录、文件权限、扩展版本与回执。');
  process.exitCode = 1;
});
