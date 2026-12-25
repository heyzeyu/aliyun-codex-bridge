import { connect } from 'node:tls';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { check, Problem, compile } from './catalog.mjs';
import { clean, isPrivate } from './results.mjs';

const error = (code = 'REDIS_UNAVAILABLE') =>
  new Problem(code, '请检查本机指定实例的 Redis 授权、TLS 证书、网络和数据权限。');
async function credentials(scope, a) {
  const path = join(homedir(), '.config', 'aliyun-codex-bridge', 'redis.json');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
    () => null,
  );
  check(file, 'REDIS_CONFIG_REQUIRED', '需要预先配置本人私有的 Redis 连接文件，不能在对话中提供密码。');
  try {
    const stat = await file.stat();
    check(
      stat.isFile() &&
        stat.nlink === 1 &&
        stat.uid === process.getuid() &&
        !(stat.mode & 0o077) &&
        stat.size < 65536,
      'UNSAFE_REDIS_FILE',
    );
    const config = JSON.parse(await file.readFile('utf8'));
    const entry = config[[scope.profile, scope.region, a.instance_id].join(':')];
    check(
      entry &&
        typeof entry.password === 'string' &&
        entry.password.length > 0 &&
        (!entry.user || typeof entry.user === 'string'),
      'REDIS_CONFIG_REQUIRED',
      '指定实例未配置本人的 Redis 数据库认证。',
    );
    return entry;
  } finally {
    await file.close();
  }
}
export function decode(buf, offset = 0, depth = 0) {
  check(depth < 4, 'BAD_REDIS_RESPONSE');
  const end = buf.indexOf('\r\n', offset);
  if (end < 0) return;
  const type = String.fromCharCode(buf[offset]),
    data = buf.subarray(offset + 1, end).toString('utf8');
  let pos = end + 2;
  if (type === '-') throw error('REDIS_REJECTED');
  if (type === '+') return [data, pos];
  check(/^-?\d+$/.test(data), 'BAD_REDIS_RESPONSE');
  const n = Number(data);
  if (type === ':') return [Number.isSafeInteger(n) ? n : data, pos];
  if (n === -1) return [null, pos];
  check(n >= 0 && n <= 65536, 'OUTPUT_LIMIT');
  if (type === '$') {
    if (buf.length < pos + n + 2) return;
    check(buf[pos + n] === 13 && buf[pos + n + 1] === 10, 'BAD_REDIS_RESPONSE');
    return [new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(pos, pos + n)), pos + n + 2];
  }
  check(type === '*' && n <= 128, 'BAD_REDIS_RESPONSE');
  const arr = [];
  for (let i = 0; i < n; i++) {
    const one = decode(buf, pos, depth + 1);
    if (!one) return;
    arr.push(one[0]);
    pos = one[1];
  }
  return [arr, pos];
}
function request(socket, parts) {
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0);
    const end = () => finish(error());
    const incoming = (chunk) => {
      try {
        data = Buffer.concat([data, chunk]);
        check(data.length <= 131072, 'OUTPUT_LIMIT');
        const r = decode(data);
        if (r) {
          check(r[1] === data.length, 'BAD_REDIS_RESPONSE');
          finish(null, r[0]);
        }
      } catch (e) {
        finish(e instanceof Problem ? e : error());
      }
    };
    function finish(e, result) {
      socket.off('data', incoming);
      socket.off('error', end);
      socket.off('close', end);
      if (e) reject(e);
      else resolve(result);
    }
    socket.on('data', incoming);
    socket.once('error', end);
    socket.once('close', end);
    if (socket.destroyed) return end();
    socket.write(
      '*' +
        parts.length +
        '\r\n' +
        parts.map((x) => '$' + Buffer.byteLength(String(x)) + '\r\n' + x + '\r\n').join(''),
    );
  });
}
async function session(scope, a, endpoint, run) {
  const auth = await credentials(scope, a);
  const socket = connect({
    ...endpoint,
    servername: endpoint.host,
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true,
  });
  socket.on('error', () => {});
  const deadline = setTimeout(() => socket.destroy(), 15000);
  try {
    await new Promise((ok, no) => {
      socket.once('secureConnect', ok);
      socket.once('error', () => no(error()));
      socket.once('close', () => no(error()));
    });
    const call = (...args) => request(socket, args);
    check(
      (await call('AUTH', ...[auth.user, auth.password].filter(Boolean))) === 'OK',
      'REDIS_REJECTED',
    );
    if (a.db) check((await call('SELECT', a.db)) === 'OK', 'REDIS_REJECTED');
    return await run(call);
  } finally {
    clearTimeout(deadline);
    socket.destroy();
  }
}
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
export class RedisStore {
  constructor(cli, scope, transport = session) {
    this.cli = cli;
    this.scope = scope;
    this.transport = transport;
  }
  async withKey(a, run) {
    const { instance_id: id, key } = a;
    check(
      /^r-[a-z0-9-]{3,72}$/.test(id) &&
        /^[\p{L}\p{N}_.:{}-]{1,256}$/u.test(key) &&
        !isPrivate(key) &&
        !/(?:pass|auth|login|session|otp|verification|cookie|credential|token|keypair|secret|captcha)(?:$|[:._-])/i.test(
          key,
        ) &&
        clean(key) === key,
      'INVALID_REDIS_KEY',
      '仅限精确普通业务 Key。',
    );
    const cmd = 'r-kvstore DescribeInstanceAttribute';
    const data = await this.cli.request(
      this.scope,
      cmd,
      compile(cmd, { InstanceId: id }, this.scope.region),
    );
    const targets = data.Instances?.DBInstanceAttribute;
    check(Array.isArray(targets) && targets.length === 1, 'TARGET_MISMATCH');
    const t = targets[0],
      host = t.ConnectionDomain,
      port = Number(t.Port);
    check(
      t.InstanceId === id &&
        t.RegionId === this.scope.region &&
        t.InstanceStatus === 'Normal' &&
        /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:redis|kvstore|tair)(?:\.rds)?\.aliyuncs\.com$/i.test(host) &&
        Number.isInteger(port) &&
        port > 0 &&
        port <= 65535,
      'TARGET_MISMATCH',
    );
    return this.transport(this.scope, a, { host, port }, run);
  }
  async read(a) {
    const { key, operation, field } = a;
    check(
      [
        'GET',
        'EXISTS',
        'TYPE',
        'PTTL',
        'TTL',
        'STRLEN',
        'HGET',
        'HLEN',
        'LLEN',
        'SCARD',
        'ZCARD',
      ].includes(operation) &&
        (operation === 'HGET' ? !!field && !isPrivate(field) && clean(field) === field : !field),
      'INVALID_REDIS_OPERATION',
    );
    const v = await this.withKey(a, (run) => run(operation, key, ...(field ? [field] : [])));
    const output =
      typeof v === 'string' && /^\s*[\[{]/.test(v)
        ? (() => {
            try {
              return JSON.parse(v);
            } catch {
              return v;
            }
          })()
        : v;
    return { ...this.scope, ...a, db: a.db ?? 0, value: clean(output) };
  }
  async prepare(a) {
    const put = a.operation === 'SET';
    check(
      put
        ? typeof a.value === 'string' &&
            clean(a.value) === a.value &&
            !/^\s*[\[{]/.test(a.value) &&
            a.ttl_seconds
        : a.operation === 'DEL' && !a.value && !a.ttl_seconds,
      'INVALID_REDIS_OPERATION',
    );
    const last = await this.withKey(a, (run) => run('GET', a.key));
    check(put || last !== null, 'NOT_FOUND');
    return { fingerprint: hash(last), exists: last !== null };
  }
  async apply(item, guard) {
    const { args: a, prepared } = item;
    return this.withKey(a, async (run) => {
      check((await run('WATCH', a.key)) === 'OK', 'REDIS_UNAVAILABLE');
      const before = await run('GET', a.key);
      check(hash(before) === prepared.fingerprint, 'TARGET_CHANGED');
      await guard();
      check((await run('MULTI')) === 'OK', 'REDIS_UNAVAILABLE');
      check(
        (await run(
          a.operation,
          a.key,
          ...(a.operation === 'SET' ? [a.value, 'EX', a.ttl_seconds] : []),
        )) === 'QUEUED',
        'REDIS_REJECTED',
      );
      let result;
      try {
        result = await run('EXEC');
      } catch {
        throw new Problem('MUTATION_OUTCOME_UNKNOWN', '请先核对指定 Key 的状态，不要自动重放。');
      }
      check(result !== null, 'TARGET_CHANGED', '并发更新，Redis 已取消事务。');
      check(
        Array.isArray(result) &&
          result.length === 1 &&
          (a.operation === 'SET' ? result[0] === 'OK' : result[0] === 1),
        'MUTATION_OUTCOME_UNKNOWN',
      );
      const receipt = {
        ...this.scope,
        operation: a.operation,
        key: a.key,
        db: a.db ?? 0,
        instance_id: a.instance_id,
        submitted: true,
      };
      try {
        const after = await run('GET', a.key);
        return {
          ...receipt,
          verification:
            after === (a.operation === 'SET' ? a.value : null) ? 'verified' : 'read_back_mismatch',
        };
      } catch {
        return { ...receipt, verification: 'read_back_required' };
      }
    });
  }
}
