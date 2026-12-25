import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalog, check, entries, page, Problem } from './catalog.mjs';

const run = promisify(execFile);
async function binary() {
  for (const path of ['/opt/homebrew/bin/aliyun', '/usr/local/bin/aliyun', '/usr/bin/aliyun']) {
    try {
      await access(path, 1);
      return path;
    } catch {}
  }
}
export async function compatibility(a) {
  const bin = await binary();
  if (!bin) return { installed: false, pinned: catalog.version, compatible: false };
  const home = await mkdtemp(join(tmpdir(), 'aliyun-compat-'));
  const opts = {
    env: {
      PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
      HOME: home,
      ALIBABA_CLOUD_CLI_TELEMETRY_DISABLE: '1',
    },
    timeout: 12000,
    maxBuffer: 8388608,
  };
  try {
    const version = (await run(bin, ['version'], opts)).stdout.trim();
    check(/^\d+\.\d+\.\d+([-.][\w.]+)?$/.test(version), 'UNKNOWN_CLI_VERSION');
    const result = {
      installed: true,
      pinned: catalog.version,
      version,
      compatible: version === catalog.version,
      online_calls: false,
      changed: false,
    };
    const help = async (args) =>
      JSON.parse(
        (
          await run(
            bin,
            [
              ...args,
              '--help-all',
              '--language',
              'zh',
              '--cli-ai-mode',
              '--auto-plugin-install',
              'false',
            ],
            opts,
          )
        ).stdout,
      );
    const root = await help([]);
    check(
      root.schemaVersion === 'v1' && root.version === version && !root.result.truncated,
      'SCHEMA_MISMATCH',
    );
    const known = new Set(catalog.products.map((p) => p.code)),
      latest = new Set(root.products.map((p) => p.code));
    result.added_products = [...latest].filter((k) => !known.has(k));
    result.removed_products = [...known].filter((k) => !latest.has(k));
    if (a.product) {
      check(latest.has(a.product) && /^[a-z0-9][a-z0-9-]+$/.test(a.product), 'UNKNOWN_PRODUCT');
      const d = await help([a.product]);
      check(d.product?.code === a.product && !d.result.truncated, 'SCHEMA_MISMATCH');
      const now = new Set(d.apis.map((x) => x.name)),
        previous = new Set(
          catalog.products.find((x) => x.code === a.product)?.commands.map((x) => x[0]) || [],
        );
      const changes = [
        ...[...now].filter((x) => !previous.has(x)).map((action) => ({ action, kind: 'new' })),
        ...[...previous].filter((x) => !now.has(x)).map((action) => ({ action, kind: 'removed' })),
        ...d.apis
          .filter(
            (x) =>
              previous.has(x.name) &&
              !!x.deprecated !== !!entries.get(a.product + ' ' + x.name)?.deprecated,
          )
          .map((x) => ({ action: x.name, kind: 'deprecation_changed' })),
      ];
      result.product = a.product;
      result.selected_version = d.product.selectedVersion;
      result.pinned_product_version = catalog.products.find((x) => x.code === a.product)?.version;
      result.changes = page(changes, a.offset, a.limit);
    }
    return result;
  } catch (e) {
    if (e instanceof Problem) throw e;
    throw new Problem('CLI_AUDIT_FAILED', '无法核对本机 CLI 与离线目录。');
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {});
  }
}
