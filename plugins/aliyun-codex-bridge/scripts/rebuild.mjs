// Produce a candidate in a new directory. Never mutate an installed copy,
// change the active profile, download executables, publish or promote on its own.
import { mkdtemp, cp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
const target = process.argv[2],
  root = fileURLToPath(new URL('..', import.meta.url));
if (!target || !process.argv[3] || !/^\d+\.\d+\.\d+$/.test(target))
  throw Error('Usage: node scripts/rebuild.mjs <reviewed-version> <existing-parent-outside-repo>');
if (execFileSync('aliyun', ['version'], { encoding: 'utf8' }).trim() !== target)
  throw Error('Install and verify the requested official CLI first.');
const parent = resolve(process.argv[3]);
if ((parent + '/').startsWith(root)) throw Error('Select a parent directory outside the plugin.');
const out = await mkdtemp(join(parent, 'aliyun-candidate-'));
const scratch = await mkdtemp(join(tmpdir(), 'aliyun-compile-'));
const cwd = join(out, 'aliyun-codex-bridge');
const run = (cmd, ...args) => {
  const r = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: false,
    env: { PATH: process.env.PATH, HOME: scratch, ALIBABA_CLOUD_CLI_TELEMETRY_DISABLE: '1' },
  });
  if (r.status !== 0) throw Error('Candidate not verified: ' + args[0]);
};
try {
  for (const path of [
    '.codex-plugin',
    '.mcp.json',
    'mcp',
    'test',
    'scripts',
    'assets',
    'skills',
    'README.md',
    'package.json',
  ])
    await cp(join(root, path), join(cwd, path), { recursive: true });
  const script = (name, ...args) => run(process.execPath, 'scripts/' + name + '.mjs', ...args);
  script('catalog', '--accept-version=' + target);
  script('schema');
  script('collect', scratch);
  run('python3', 'scripts/metadata.py', scratch);
  script('expand', scratch);
  script('routes', scratch, '--fresh');
  script('catalog', '--audit');
  script('dry-run');
  run(process.execPath, '--test');
  script('smoke');
  console.log('Validated candidate for review', cwd);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
