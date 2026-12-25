import { constants } from 'node:fs';
import { open, mkdtemp, lstat, realpath, mkdir, link, rm, readdir, chmod } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { check, Problem } from './catalog.mjs';
import { clean } from './results.mjs';

const maxBytes = 512 * 1024 * 1024;
const objects = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

const normalize = (v) =>
  String(v || '')
    .replaceAll('"', '')
    .toLowerCase();
function safeKey(s, prefix = false) {
  check(
    typeof s === 'string' &&
      /^[\p{L}\p{N}_][\p{L}\p{N}_./ +()-]*$/u.test(s) &&
      !s.includes('//') &&
      !s.split('/').some((k) => k === '.' || k === '..') &&
      (prefix || !s.endsWith('/')) &&
      clean(s) === s,
    'BAD_OBJECT',
    '仅允许明确的对象名，不支持通配、URL、目录传输或相对路径。',
  );
  return s;
}
function target(a) {
  check(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(a.bucket || ''), 'BAD_BUCKET');
  const args = ['--bucket', a.bucket, '--key', safeKey(a.key)];
  if (a.version_id) {
    check(
      /^[A-Za-z0-9_][A-Za-z0-9_.=/-]{0,511}$/.test(a.version_id) && a.version_id !== 'null',
      'INVALID_VERSION',
    );
    args.push('--version-id', a.version_id);
  }
  return args;
}
async function head(cli, scope, a) {
  const raw = await cli.oss(scope, ['api', 'head-object', ...target(a)]);
  const meta = Object.fromEntries(
    Object.entries(raw.Header || raw).map(([k, v]) => [
      k.toLowerCase().replaceAll('-', ''),
      objects(v)[0],
    ]),
  );
  const bytes = Number(meta.contentlength),
    etag = normalize(meta.etag);
  check(
    Number.isSafeInteger(bytes) && bytes >= 0 && /^[0-9a-f-]{8,100}$/.test(etag),
    'INVALID_HEAD',
    '未获取到对象大小或 ETag。',
  );
  if (a.version_id) check(meta.xossversionid === a.version_id, 'VERSION_MISMATCH');
  return { bytes, etag, modified: clean(meta.lastmodified), version_id: meta.xossversionid ?? null };
}
async function absent(cli, scope, a) {
  try {
    await head(cli, scope, a);
  } catch (e) {
    if (e.code === 'NO_OBJECT') return;
    throw e;
  }
  throw new Problem('OBJECT_EXISTS', '目标已存在，拒绝覆盖。');
}
export async function browseOss(cli, scope, a) {
  if (a.kind === 'head')
    return { ...scope, bucket: a.bucket, key: a.key, ...(await head(cli, scope, a)) };
  const buckets = a.kind === 'buckets',
    limit = a.limit ?? 50;
  const args = ['api', buckets ? 'list-buckets' : 'list-objects-v2', '--max-keys', String(limit)];
  if (!buckets) {
    check(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(a.bucket || ''), 'BAD_BUCKET');
    args.push('--bucket', a.bucket);
  }
  if (a.prefix) args.push('--prefix', safeKey(a.prefix, true));
  if (a.start_after) args.push(buckets ? '--marker' : '--start-after', safeKey(a.start_after, true));
  const raw = await cli.oss(scope, args);
  check(buckets ? 'Buckets' in raw || 'IsTruncated' in raw : raw.Name === a.bucket, 'BAD_RESPONSE');
  const data = objects(buckets ? raw.Buckets?.Bucket : raw.Contents);
  const rows = data.slice(0, limit).map((i) =>
    clean(
      buckets
        ? {
            name: i.Name,
            region: i.Region ?? i.Location,
            storage: i.StorageClass,
            created: i.CreationDate,
          }
        : {
            key: i.Key,
            size: Number(i.Size),
            modified: i.LastModified,
            etag: normalize(i.ETag),
            storage: i.StorageClass,
          },
    ),
  );
  const more = raw.IsTruncated == null ? data.length >= limit : String(raw.IsTruncated) === 'true';
  return {
    ...scope,
    kind: a.kind,
    bucket: a.bucket,
    rows,
    has_more: more,
    ...(more && rows.length ? { start_after: buckets ? rows.at(-1).name : rows.at(-1).key } : {}),
  };
}
function localFile(root, name) {
  check(
    typeof name === 'string' &&
      /^[\p{L}\p{N}_][\p{L}\p{N}_. +()-]{0,159}$/u.test(name) &&
      !/(?:^|[._ -])(?:config|credentials?|secrets?|cookies?|id_rsa|id_ed25519|token|env)(?:[._ -]|$)|\.(?:pem|key|pfx|p12|jks|kdbx|ssh|mobileconfig)$/i.test(
        name,
      ) &&
      clean(name) === name,
    'INVALID_FILE',
    '仅接受传输目录内的单个普通文件名，禁止密钥与配置文件。',
  );
  return join(root, name);
}
async function safeRoot(root, create = false) {
  check((await realpath(dirname(root))) === dirname(root), 'UNSAFE_DIRECTORY');
  if (create) await mkdir(root, { recursive: true, mode: 0o700 });
  const s = await lstat(root).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (!s) {
    check(!create, 'UNSAFE_DIRECTORY');
    return;
  }
  check(
    s.isDirectory() &&
      !s.isSymbolicLink() &&
      (await realpath(root)) === root &&
      s.uid === process.getuid() &&
      !(s.mode & 0o022),
    'UNSAFE_DIRECTORY',
  );
}
async function source(path, stage) {
  const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await f.stat();
    check(
      s.isFile() && s.nlink === 1 && s.size <= maxBytes && s.uid === process.getuid(),
      'INVALID_FILE',
      '文件必须为本人所有的普通文件且不超过 512 MiB。',
    );
    const out = stage ? await open(stage, 'wx', 0o600) : null;
    try {
      const sha = createHash('sha256'),
        integrity = createHash('md5');
      let used = 0;
      for await (const chunk of f.createReadStream({ autoClose: false, highWaterMark: 256 * 1024 })) {
        used += chunk.length;
        check(used <= s.size, 'FILE_CHANGED');
        sha.update(chunk);
        integrity.update(chunk);
        if (out) await out.writeFile(chunk);
      }
      const end = await f.stat();
      check(
        used === s.size && end.size === used && end.mtimeMs === s.mtimeMs && end.nlink === 1,
        'FILE_CHANGED',
      );
      return { bytes: used, sha256: sha.digest('hex'), md5: integrity.digest('hex') };
    } finally {
      await out?.close();
    }
  } finally {
    await f.close();
  }
}
async function noDestination(path) {
  try {
    await lstat(path);
  } catch (e) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  throw new Problem('LOCAL_EXISTS', '本地文件已存在，拒绝覆盖。');
}
export class OssTransfer {
  constructor(cli, scope, root = join(homedir(), 'Downloads', 'AliyunBridge')) {
    this.cli = cli;
    this.scope = scope;
    this.root = root;
  }
  async prepare(a) {
    target(a);
    const { operation, bucket, key, filename, version_id } = a;
    check(!a.replace_version || operation === 'upload', 'INVALID_VERSION');
    const view = { operation, bucket, key, filename, version_id };
    if (operation === 'delete_version') {
      check(version_id && !filename, 'VERSION_REQUIRED', '仅允许删除指定的非空对象版本。');
      return { ...view, ...(await head(this.cli, this.scope, a)) };
    }
    const path = localFile(this.root, filename);
    await safeRoot(this.root);
    if (operation === 'upload') {
      check(!version_id, 'INVALID_VERSION');
      const data = await source(path);
      if (a.replace_version) {
        check(
          /^[A-Za-z0-9_][A-Za-z0-9_.=/-]{0,511}$/.test(a.replace_version) &&
            a.replace_version !== 'null',
          'INVALID_VERSION',
        );
        const prev = await head(this.cli, this.scope, a);
        const policy = await this.cli.oss(this.scope, [
          'api',
          'get-bucket-versioning',
          '--bucket',
          bucket,
        ]);
        check(
          prev.version_id === a.replace_version && policy.Status === 'Enabled',
          'UNVERSIONED_OVERWRITE',
          '覆盖仅支持已开启版本控制且当前版本一致的对象。',
        );
        view.replace_version = prev.version_id;
      } else await absent(this.cli, this.scope, a);
      return { ...view, bytes: data.bytes, sha256: data.sha256 };
    }
    await noDestination(path);
    const meta = await head(this.cli, this.scope, a);
    check(meta.bytes <= maxBytes, 'OUTPUT_LIMIT', '下载文件不能超过 512 MiB。');
    return { ...view, ...meta };
  }
  async apply({ args: a, prepared }, guard) {
    const { scope, cli, root } = this;
    const now = await this.prepare(a);
    check(
      JSON.stringify(now) === JSON.stringify(prepared),
      'TARGET_CHANGED',
      '文件或对象发生变化，请重新预览。',
    );
    const result = { ...scope, ...now, submitted: true };
    await guard();
    if (a.operation === 'delete_version') {
      await cli.oss(scope, ['api', 'delete-object', ...target(a)], true);
      try {
        await guard();
        await head(cli, scope, a);
        return { ...result, verification: 'read_back_mismatch' };
      } catch (e) {
        return { ...result, verification: e.code === 'NO_OBJECT' ? 'verified' : 'read_back_required' };
      }
    }
    await safeRoot(root, true);
    const stage = await mkdtemp(join(root, '.stage-'));
    const temp = join(stage, 'payload'),
      path = localFile(root, a.filename);
    try {
      if (a.operation === 'upload') {
        const buf = await source(path, temp);
        check(buf.sha256 === now.sha256, 'FILE_CHANGED');
        await guard();
        await cli.oss(
          scope,
          [
            'api',
            'put-object',
            ...target(a),
            '--body',
            'file://' + temp,
            ...(a.replace_version ? [] : ['--forbid-overwrite']),
          ],
          true,
        );
        try {
          await guard();
          const after = await head(cli, scope, a);
          const match =
            after.bytes === buf.bytes &&
            after.etag === buf.md5 &&
            (!a.replace_version || (after.version_id && after.version_id !== a.replace_version));
          return { ...result, verification: match ? 'verified' : 'read_back_required' };
        } catch {
          return { ...result, verification: 'read_back_required' };
        }
      }
      const args = ['cp', 'oss://' + a.bucket + '/' + a.key, temp, '--no-progress', '--ignore-existing'];
      if (a.version_id) args.push('--version-id', a.version_id);
      await cli.oss(scope, args, false, true);
      await guard();
      const data = await source(temp);
      const after = await head(cli, scope, a);
      check(
        after.etag === now.etag && data.bytes === now.bytes && after.version_id === now.version_id,
        'TARGET_CHANGED',
      );
      if (/^[a-f0-9]{32}$/.test(now.etag) && !now.version_id)
        check(data.md5 === now.etag, 'CHECKSUM_MISMATCH');
      await chmod(temp, 0o600);
      await safeRoot(root);
      await link(temp, path);
      return { ...result, verification: 'verified', sha256: data.sha256 };
    } finally {
      await rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  }
}
// Expand sync requests once. The ticket contains the exact paths, never a live wildcard.
export class OssBatch {
  constructor(cli, scope, root = join(homedir(), 'Downloads', 'AliyunBridge')) {
    this.cli = cli;
    this.scope = scope;
    this.root = root;
  }
  async dir(parts, create) {
    await safeRoot(this.root, create);
    let dir = this.root,
      missing = false;
    for (const segment of parts) {
      dir = localFile(dir, segment);
      if (missing) continue;
      if (create)
        await mkdir(dir, { mode: 0o700 }).catch((e) => {
          if (e.code !== 'EEXIST') throw e;
        });
      const stat = await lstat(dir).catch((e) => {
        if (e.code === 'ENOENT') return null;
        throw e;
      });
      if (!stat) {
        missing = true;
        continue;
      }
      check(
        stat.isDirectory() &&
          stat.uid === process.getuid() &&
          !(stat.mode & 0o022) &&
          !stat.isSymbolicLink() &&
          (await realpath(dir)) === dir,
        'UNSAFE_DIRECTORY',
      );
    }
    return { dir, missing };
  }
  async plan(a) {
    check(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(a.bucket), 'BAD_BUCKET');
    const upload = a.operation === 'upload';
    let files = [];
    if (a.files) {
      check(!a.folder && !a.prefix, 'INVALID_SCOPE');
      for (const file of a.files) {
        check(
          Object.keys(file).every((k) => ['key', 'filename'].includes(k)) &&
            typeof file.filename === 'string' &&
            typeof file.key === 'string',
          'INVALID_FILE',
        );
        files.push({ key: file.key, filename: file.filename });
      }
    } else {
      check(
        a.folder && a.prefix?.endsWith('/'),
        'INVALID_SCOPE',
        '同步需要明确的本地子目录及以 / 结尾的对象前缀。',
      );
      safeKey(a.prefix, true);
      localFile(this.root, a.folder);
      if (upload) {
        const walk = async (parts) => {
          check(parts.length <= 8, 'INPUT_LIMIT');
          const { dir, missing } = await this.dir(parts, false);
          check(!missing, 'LOCAL_NOT_FOUND');
          for (const entry of await readdir(dir, { withFileTypes: true })) {
            if (entry.name === '.DS_Store') continue;
            localFile(dir, entry.name);
            check(!entry.isSymbolicLink(), 'UNSAFE_DIRECTORY');
            if (entry.isDirectory()) {
              await walk([...parts, entry.name]);
              continue;
            }
            check(
              entry.isFile() && files.length < 20,
              'BATCH_LIMIT',
              '单批最多 20 个普通文件，请缩小目录。',
            );
            files.push({
              filename: [...parts, entry.name].join('/'),
              key: a.prefix + [...parts.slice(1), entry.name].join('/'),
            });
          }
        };
        await walk([a.folder]);
      } else {
        const list = await browseOss(this.cli, this.scope, {
          kind: 'objects',
          bucket: a.bucket,
          prefix: a.prefix,
          limit: 22,
        });
        check(!list.has_more, 'BATCH_LIMIT', '对象超出预览范围，请缩小前缀。');
        for (const row of list.rows) {
          check(row.key?.startsWith(a.prefix), 'TARGET_MISMATCH');
          if (row.key.endsWith('/')) continue;
          files.push({ key: row.key, filename: a.folder + '/' + row.key.slice(a.prefix.length) });
        }
      }
    }
    check(files.length > 0 && files.length <= 20, 'BATCH_LIMIT', '请指定 1 到 20 个文件。');
    check(
      new Set(files.map((x) => x.key)).size === files.length &&
        new Set(files.map((x) => x.filename.normalize('NFC').toLowerCase())).size === files.length,
      'DUPLICATE_TARGET',
    );
    const items = [];
    let bytes = 0;
    for (const file of files) {
      const parts = file.filename.split('/'),
        filename = parts.pop();
      check(parts.length <= 8, 'INPUT_LIMIT');
      const { dir, missing } = await this.dir(parts, false);
      const args = { operation: a.operation, bucket: a.bucket, key: file.key, filename };
      localFile(dir, filename);
      target(args);
      let prepared;
      try {
        if (missing) {
          check(!upload, 'LOCAL_NOT_FOUND');
          const meta = await head(this.cli, this.scope, args);
          check(meta.bytes <= maxBytes, 'OUTPUT_LIMIT');
          prepared = { ...args, version_id: undefined, ...meta };
        } else prepared = await new OssTransfer(this.cli, this.scope, dir).prepare(args);
      } catch (e) {
        if (!a.files && ['OBJECT_EXISTS', 'LOCAL_EXISTS'].includes(e.code)) {
          const local = await source(localFile(dir, filename)),
            remote = await head(this.cli, this.scope, args);
          check(
            local.bytes === remote.bytes && local.md5 === remote.etag,
            'SYNC_CONFLICT',
            '同名文件内容不一致，未覆盖。请单独处理该目标。',
          );
          items.push({ skip: true, ...file });
          continue;
        }
        throw e;
      }
      bytes += prepared.bytes;
      check(bytes <= 1073741824, 'BATCH_LIMIT', '单批总大小最多 1 GiB。');
      items.push({ args, prepared, parts, ...file });
    }
    return { items, bytes };
  }
  async apply({ prepared }, guard) {
    const results = [];
    for (const item of prepared.items) {
      const { key, filename } = item;
      if (item.skip) {
        results.push({ key, filename, submitted: false, verification: 'already_matches_at_preview' });
        continue;
      }
      try {
        await guard();
        const { dir } = await this.dir(item.parts, item.args.operation === 'download');
        const result = await new OssTransfer(this.cli, this.scope, dir).apply(item, guard);
        results.push({ key, filename, submitted: result.submitted, verification: result.verification });
        if (result.verification !== 'verified') break;
      } catch (e) {
        results.push({
          key,
          filename,
          error: e instanceof Problem ? e.code : 'LOCAL_ERROR',
          verification: 'check_before_retry',
        });
        break;
      }
    }
    return {
      ...this.scope,
      results,
      unattempted: prepared.items.length - results.length,
      complete:
        results.length === prepared.items.length &&
        results.every((x) => ['verified', 'already_matches_at_preview'].includes(x.verification)),
    };
  }
}
