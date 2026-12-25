// Rebuild using only the installed CLI's local structured help. No account calls.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile, readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
const run = promisify(execFile);
const file = new URL('../mcp/catalog.json.gz', import.meta.url);
const previous = JSON.parse(gunzipSync(await readFile(file)));
const home = await mkdtemp(join(tmpdir(), 'aliyun-audit-'));
const audit = process.argv.includes('--audit');
async function help(...args) {
  const { stdout } = await run(
    'aliyun',
    [...args, '--help-all', '--cli-ai-mode', '--language', 'zh', '--auto-plugin-install', 'false'],
    {
      env: { PATH: process.env.PATH, HOME: home, ALIBABA_CLOUD_CLI_TELEMETRY_DISABLE: '1' },
      timeout: 20000,
      maxBuffer: 8388608,
    },
  );
  const data = JSON.parse(stdout);
  if (data.result.truncated || data.schemaVersion !== 'v1') throw new Error('Incomplete local CLI help');
  return data;
}
const root = await help();
if (
  (!audit &&
    root.version !== previous.version &&
    !process.argv.includes('--accept-version=' + root.version)) ||
  root.products.length < 300
)
  throw new Error('Review CLI upgrade before rebuilding');
const products = [];
const extensions = root.extensions.map(({ name, description }) => ({
  name,
  description: description?.slice(0, 120),
}));
const queue = root.products.slice();
const failures = [];
async function scan() {
  while (queue.length) {
    const { code, name, distribution } = queue.shift();
    try {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(code)) throw new Error('Unsupported product code');
      const { apis = [], product, result } = await help(code);
      if (product.code !== code || apis.length !== result.total)
        throw new Error('Product or API count mismatch');
      const commands = apis.map((a) => {
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(a.name)) throw new Error('Unexpected action name');
        const desc = (a.description || '')
          .replace(/https?:\/\/\S+/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 105);
        return a.deprecated ? [a.name, desc, 1] : [a.name, desc];
      });
      products.push({ code, name, distribution, version: product.selectedVersion, commands });
    } catch (e) {
      failures.push([code, e.message.slice(0, 120)]);
    }
  }
}
await Promise.all(Array.from({ length: 4 }, scan));
products.sort((a, b) => a.code.localeCompare(b.code, 'en'));
console.log({
  products: products.length,
  apis: products.reduce((a, b) => a + b.commands.length, 0),
  deprecated: products.reduce((a, b) => a + b.commands.filter((x) => x[2]).length, 0),
  extensions: extensions.length,
  failures: failures.slice(0, 15),
});
if (failures.length) process.exitCode = 1;
else if (audit) {
  const index = (ps) =>
    new Map(
      ps.flatMap((p) =>
        p.commands.map(([name, , deprecated]) => [p.code + ' ' + name, p.version + ':' + !!deprecated]),
      ),
    );
  const old = index(previous.products),
    now = index(products);
  const added = [...now.keys()].filter((k) => !old.has(k)),
    removed = [...old.keys()].filter((k) => !now.has(k)),
    changed = [...old.keys()].filter((k) => now.has(k) && old.get(k) !== now.get(k));
  const extensionChanges = [
    ...new Set([...previous.extensions, ...extensions].map((e) => e.name)),
  ].filter(
    (name) =>
      previous.extensions.some((e) => e.name === name) !== extensions.some((e) => e.name === name),
  );
  console.log(
    JSON.stringify({
      pinned: previous.version,
      installed: root.version,
      added,
      removed,
      version_or_deprecation_changed: changed,
      extensionChanges,
    }),
  );
  if (
    added.length ||
    removed.length ||
    changed.length ||
    extensionChanges.length ||
    root.version !== previous.version
  )
    process.exitCode = 2;
} else
  await writeFile(
    new URL('../mcp/catalog.json.gz', import.meta.url),
    gzipSync(JSON.stringify({ version: root.version, products, extensions }), { level: 9 }),
  );
