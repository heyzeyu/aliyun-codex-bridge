import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gzipSync, gunzipSync } from 'node:zlib';
import { writeFile, readFile } from 'node:fs/promises';
import { curated as reads, manualWrites as writes, lifecycle } from '../mcp/policy.mjs';
const run = promisify(execFile);
const catalog = JSON.parse(
  gunzipSync(await readFile(new URL('../mcp/catalog.json.gz', import.meta.url))),
);
const todo = [...reads, ...writes.keys(), ...lifecycle.keys()];
const schemas = {};
const errors = [];
async function build() {
  while (todo.length) {
    const cmd = todo.shift();
    const [prod, action] = cmd.split(' ');
    const p = catalog.products.find((p) => p.code === prod);
    const item = p?.commands.find((c) => c[0] === action);
    if (!item || item[2]) {
      errors.push([cmd, !item ? 'missing' : 'deprecated']);
      continue;
    }
    try {
      const { stdout } = await run(
        'aliyun',
        [
          prod,
          action,
          '--help-all',
          '--cli-ai-mode',
          '--language',
          'zh',
          '--auto-plugin-install',
          'false',
        ],
        {
          maxBuffer: 4194304,
          timeout: 10000,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            ALIBABA_CLOUD_CLI_TELEMETRY_DISABLE: '1',
          },
        },
      );
      const j = JSON.parse(stdout);
      if (
        j.api?.name !== action ||
        j.product?.code !== prod ||
        j.api.operation.apiVersion !== p.version ||
        j.result.truncated
      )
        throw Error('Unexpected schema');
      schemas[cmd] = {
        version: p.version,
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
              .slice(0, 155),
          }),
        ),
      };
    } catch (e) {
      errors.push([cmd, e.message.slice(0, 100)]);
    }
  }
}
await Promise.all(Array.from({ length: 4 }, build));
console.log({
  read: reads.size,
  write: writes.size + lifecycle.size,
  schemas: Object.keys(schemas).length,
  errors,
});
if (errors.length) process.exitCode = 1;
else
  await writeFile(
    new URL('../mcp/schema.json.gz', import.meta.url),
    gzipSync(
      JSON.stringify(Object.fromEntries(Object.entries(schemas).sort(([a], [b]) => a.localeCompare(b)))),
      { level: 9 },
    ),
  );
