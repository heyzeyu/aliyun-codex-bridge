// Snapshot local parameter names and types separately from public RAM classifications.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { readFile, writeFile, mkdir, access, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
const cli = promisify(execFile);
const catalog = JSON.parse(
  gunzipSync(await readFile(new URL('../mcp/catalog.json.gz', import.meta.url))),
);
const out = join(process.argv[2], catalog.version, 'args');
await mkdir(out, { recursive: true });
const env = {
  PATH: process.env.PATH,
  HOME: await mkdtemp(join(tmpdir(), 'aliyun-args-')),
  ALIBABA_CLOUD_CLI_TELEMETRY_DISABLE: '1',
};
if ((await cli('aliyun', ['version'], { env })).stdout.trim() !== catalog.version)
  throw Error('CLI mismatch');
const jobs = catalog.products.slice().sort((a, b) => b.commands.length - a.commands.length);
let errors = 0,
  total = 0;
async function build() {
  while (jobs.length) {
    const { code, version, commands } = jobs.shift();
    const path = join(out, code + '.json.gz');
    let actions = {};
    if (
      await access(path).then(
        () => true,
        () => false,
      )
    ) {
      const previous = JSON.parse(gunzipSync(await readFile(path)));
      if (previous.version === version) actions = previous.actions;
    }
    for (const [action] of commands) {
      if (Object.hasOwn(actions, action)) continue;
      try {
        const { stdout } = await cli(
          'aliyun',
          [
            code,
            action,
            '--help-all',
            '--cli-ai-mode',
            '--language',
            'zh',
            '--auto-plugin-install',
            'false',
          ],
          { env, timeout: 10000, maxBuffer: 4194304 },
        );
        const j = JSON.parse(stdout);
        if (
          j.schemaVersion !== 'v1' ||
          j.api.cmdFullName !== code + ' ' + action ||
          j.product.code !== code ||
          j.api.operation.apiVersion !== version ||
          j.result.truncated ||
          j.api.operation.protocol !== 'HTTPS'
        )
          throw Error('Schema mismatch');
        actions[action] = {
          style: j.api.operation.apiStyle,
          method: j.api.operation.method,
          parameters: (j.parameterSets?.camel || []).map(
            ({ name, type, location, required, serialization, constraints, help }) => ({
              name,
              type,
              location,
              required,
              serialization,
              constraints,
              help: help
                ?.replace(/https?:\/\/\S+/g, '')
                .replace(/\s+/g, ' ')
                .slice(0, 90),
            }),
          ),
        };
        total++;
      } catch {
        errors++;
      }
    }
    await writeFile(path, gzipSync(JSON.stringify({ version, actions })));
  }
}
await Promise.all(Array.from({ length: 5 }, build));
console.log({ total, errors });
