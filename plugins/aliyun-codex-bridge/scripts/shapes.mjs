// Keep the field names and constraints of repeated objects, never CLI examples.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const run = promisify(execFile);
function nested(f, depth = 0) {
  const { name, type, required, constraints } = f;
  return {
    name,
    type,
    required,
    constraints,
    ...(depth < 3 && f.element?.fields
      ? { children: f.element.fields.map((n) => nested(n, depth + 1)) }
      : {}),
  };
}
export async function shapes(products, dir, env, fresh) {
  const path = join(dir, 'arrays.json');
  const saved = !fresh && existsSync(path) ? JSON.parse(readFileSync(path)) : {};
  const todo = products.filter(([cmd]) => !Object.hasOwn(saved, cmd));
  async function worker() {
    while (todo.length) {
      const [command, version] = todo.shift();
      const { stdout } = await run(
        'aliyun',
        [
          ...command.split(' '),
          '--help-all',
          '--cli-ai-mode',
          '--language',
          'zh',
          '--auto-plugin-install',
          'false',
        ],
        { env, timeout: 15000, maxBuffer: 4194304 },
      );
      const h = JSON.parse(stdout);
      if (
        h.api?.cmdFullName !== command ||
        h.product?.selectedVersion !== version ||
        h.result?.truncated
      )
        throw Error('Nested schema mismatch ' + command);
      saved[command] = Object.fromEntries(
        h.parameterSets.camel
          .filter((p) => p.serialization === 'repeatList' && p.element?.fields?.length)
          .map((p) => [p.name, p.element.fields.map((f) => nested(f))]),
      );
    }
  }
  await Promise.all(Array.from({ length: 5 }, worker));
  writeFileSync(path, JSON.stringify(saved));
  return saved;
}
