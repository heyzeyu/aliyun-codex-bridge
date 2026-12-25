#!/usr/bin/env node
// Local front-end to exactly the same Bridge as MCP. No shell strings or raw CLI passthrough.
import { createInterface } from 'node:readline/promises';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Bridge } from '../mcp/bridge.mjs';
import { check, Problem, entries, catalog } from '../mcp/catalog.mjs';
import { aliases, commandHelp, listCommands, prefix, lookup } from '../mcp/commands.mjs';

const usage = [
  '阿里云工作台 · 插件命令行',
  '在插件根目录运行 ' + prefix + ' <短命令或 MCP 工具名> [--参数 值 ...]',
  '  tools                         列出全部插件命令及对应工具',
  '  help <短命令>                 查看必填项、类型、枚举和限制',
  '  manual                        阅读完整手册和官方 aliyun 用法',
  '  products / extensions         分页浏览产品或扩展',
  '  index <产品代码或 --all>      输出完整的接口和执行方式清单（TSV）',
  '  search --product rds --query 数据库',
  '  describe rds DescribeDatabases',
  '  profiles                      列出本机配置名和状态',
  '  status --verify true          在线核验当前身份',
  '  read ecs DescribeRegions --view summary',
  '  session                       开启同一进程中的登录、翻页、预览和确认',
  '也可传 --json 加一个 JSON 对象，或 --json - 从标准输入读取。禁止在参数中填写凭证。',
  'openapi 默认预演。实际变更须在同一 session 内核对预览后明确确认。',
].join('\n');
const special = { products: 'products', extensions: 'extensions', tools: 'tools' };
const invalid = () =>
  new Problem('INVALID_ARGUMENT', '参数格式有误。请用 help <短命令> 核对字段、类型和必填项。');
function json(value) {
  check(
    typeof value === 'string' && value.length <= 30000,
    'INPUT_LIMIT',
    '请传入不超过 30000 字符的 JSON。',
  );
  try {
    return JSON.parse(value);
  } catch {
    throw new Problem('BAD_JSON', '请输入合法 JSON，字段名使用双引号。');
  }
}
function valueOf(s, spec) {
  if (spec.type === 'string') return s;
  if (spec.type === 'integer' && /^-?\d+$/.test(s)) return Number(s);
  if (spec.type === 'boolean' && ['true', 'false'].includes(s)) return s === 'true';
  if (spec.type === 'array' || spec.type === 'object') return json(s);
  throw invalid();
}
export function parseCall(argv, inSession = false) {
  const [name, ...params] = argv;
  const fixedKind = Object.hasOwn(special, name) ? special[name] : null;
  const item = commandHelp(fixedKind ? 'search' : name);
  const schema = item.input_schema.properties;
  let args = {};
  if (params[0] === '--json') {
    if (params.length !== 2) throw invalid();
    args = json(params[1]);
    if (!args || Array.isArray(args) || typeof args !== 'object') throw invalid();
  } else {
    if (Object.hasOwn(schema, 'command') && params.length && !params[0].startsWith('--')) {
      if (params.length < 2 || params[1].startsWith('--')) throw invalid();
      args.command = params.shift() + ' ' + params.shift();
    }
    for (let i = 0; i < params.length; i += 2) {
      const flag = params[i],
        value = params[i + 1];
      if (!/^--[a-z][a-z0-9_-]*$/.test(flag) || value === undefined) throw invalid();
      const key = flag.slice(2).replaceAll('-', '_');
      check(
        Object.hasOwn(schema, key) && !Object.hasOwn(args, key),
        'INVALID_FLAG',
        '有未知或重复的参数。请用 help ' + item.alias + ' 核对。',
      );
      args[key] = valueOf(value, schema[key]);
    }
  }
  if (fixedKind) {
    if (Object.hasOwn(args, 'kind')) throw invalid();
    args.kind = fixedKind;
  } else if (name === 'search' && args.kind === undefined) args.kind = 'commands';
  check(
    inSession || (!item.session_only && !Object.hasOwn(args, 'cursor')),
    'SESSION_REQUIRED',
    '登录、游标和确认票据只在原进程内有效，请先运行 ' + prefix + ' session。',
  );
  return { tool: item.tool, args };
}
async function invoke(b, argv, inSession) {
  const { tool, args } = parseCall(argv, inSession);
  const result = await b.call(tool, args);
  check(JSON.stringify(result).length <= 90000, 'OUTPUT_LIMIT', '结果过大，请缩小范围或指定 fields。');
  if (!inSession && (result.preview_id || result.next_cursor)) {
    return {
      ...result,
      cli_note: '本次进程退出后票据失效。需提交或继续翻页时，在 session 里重新发起预览或查询。',
    };
  }
  return result;
}
export async function runCommand(b, argv) {
  return invoke(b, argv, false);
}
export async function sessionCall(b, line) {
  const m = /^(\S+)(?:\s+(.+))?$/u.exec(line.trim());
  if (!m) throw invalid();
  const [, name, data] = m;
  if (name === 'help') return data ? commandHelp(data) : usage;
  return invoke(b, data ? [name, '--json', data] : [name], true);
}
function emit(result) {
  process.stdout.write((typeof result === 'string' ? result : JSON.stringify(result, null, 2)) + '\n');
}
function report(e) {
  const error =
    e instanceof Problem
      ? { code: e.code, message: e.message, details: e.details }
      : { code: 'CLI_FAILED', message: '未取得明确结果，请检查目标状态及本机环境。请勿重复提交。' };
  process.stderr.write(JSON.stringify({ error }) + '\n');
}
async function interactive(b) {
  check(
    process.stdin.isTTY && process.stdout.isTTY,
    'TTY_REQUIRED',
    'session 需要交互终端。单次调用可用 --json - 。',
  );
  const tty = createInterface({ input: process.stdin, output: process.stdout, historySize: 0 });
  emit(
    '输入短命令，参数用一行 JSON 对象。tools 列出命令，help <短命令> 查看说明，exit 退出。请勿粘贴凭证。',
  );
  try {
    for (;;) {
      const line = (await tty.question('aliyun-bridge> ')).trim();
      if (line === 'exit' || line === 'quit') return;
      if (!line) continue;
      try {
        emit(await sessionCall(b, line));
      } catch (e) {
        report(e);
      }
    }
  } finally {
    tty.close();
  }
}
export function commandIndex(product) {
  check(
    product === '--all' || catalog.products.some((p) => p.code === product),
    'UNKNOWN_PRODUCT',
    '用 index <产品代码> 或 index --all 查看指令集。',
  );
  const short = new Map(Object.entries(aliases).map(([alias, name]) => [name, alias]));
  const lines = ['product\taction\tversion\texecution\tavailability\talias\ttool\tdescription'];
  for (const d of entries.values()) {
    if (product !== '--all' && product !== d.product) continue;
    const action = d.command.split(' ')[1];
    const tool =
      d.tool ??
      (d.execution === 'read'
        ? 'read_aliyun_command'
        : d.execution === 'confirm'
          ? 'preview_aliyun_change'
          : d.execution === 'local'
            ? 'prepare_aliyun_terminal'
            : d.availability === 'conditional'
              ? 'call_aliyun_openapi'
              : 'describe_aliyun_command');
    const desc = String(d.description || '')
      .replace(/[\t\r\n]/g, ' ')
      .replace(/^[=+@-]/, "'$&");
    lines.push(
      [
        d.product,
        action,
        d.version,
        d.execution ?? '',
        d.availability,
        short.get(tool),
        tool,
        desc,
      ].join('\t'),
    );
  }
  return lines.join('\n');
}
async function stdinJSON() {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    input += chunk;
    check(input.length <= 30000, 'INPUT_LIMIT', '输入过长。');
  }
  return input;
}
async function main(argv) {
  const [cmd, arg] = argv;
  if (!cmd || (['--help', '-h', 'help'].includes(cmd) && argv.length === 1)) return emit(usage);
  if (cmd === 'manual' && argv.length === 1)
    return emit(await readFile(new URL('../skills/aliyun-cloud/COMMANDS.md', import.meta.url), 'utf8'));
  if (cmd === 'index' && argv.length === 2 && arg !== '--help') return emit(commandIndex(arg));
  if (argv.length === 2 && (cmd === 'help' || arg === '--help')) {
    const name = cmd === 'help' ? arg : cmd;
    if (['session', 'manual', 'index'].includes(name)) return emit(usage);
    return emit(commandHelp(Object.hasOwn(special, name) ? 'search' : name));
  }
  if (cmd === 'tools' && argv.length === 1) return emit(listCommands());
  if (argv.length === 3 && arg === '--json' && argv[2] === '-') {
    lookup(Object.hasOwn(special, cmd) ? 'search' : cmd);
    argv[2] = await stdinJSON();
  }
  const b = new Bridge();
  try {
    if (cmd === 'session' && argv.length === 1) return await interactive(b);
    emit(await runCommand(b, argv));
  } finally {
    b.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.on('error', (e) => {
    if (e.code !== 'EPIPE') {
      report(e);
      process.exitCode = 1;
    }
  });
  main(process.argv.slice(2)).catch((e) => {
    report(e);
    process.exitCode = 1;
  });
}
