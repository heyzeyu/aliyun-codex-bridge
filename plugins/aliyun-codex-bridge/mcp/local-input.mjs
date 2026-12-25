// Used in the user-controlled terminal and the synthetic build verifier only.
import { open, realpath, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { check } from './problem.mjs';
import { regionKeys } from './fields.mjs';
import { generated } from './native-input.mjs';

export async function readLocal(path) {
  if (!path) return {};
  check(isAbsolute(path) && (await realpath(path)) === path);
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await fd.stat();
    check(
      st.isFile() &&
        st.nlink === 1 &&
        st.size < 1048576 &&
        st.uid === process.getuid() &&
        !(st.mode & 0o077),
      'PRIVATE_FILE',
    );
    return JSON.parse(await fd.readFile('utf8'));
  } finally {
    await fd.close();
  }
}
const reserved =
  /^(?:profile|endpoint|region|regionid|accesskeyid|accesskeysecret|ststoken|realloginuseruid|configpath|processcommand|sourceprofile|skipsecureverify|yes|force|owneraccount|resourceowneraccount|ownerid|resourceownerid|header|autoplugininstall|loglevel|retrycount|proxy|constructor|prototype|proto)$/i;
const nameOK = (k) =>
  /^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/.test(k) &&
  !/^cli-/i.test(k) &&
  !reserved.test(k.replace(/[-_.]/g, ''));
function put(out, k, v, level = 0) {
  check(level < 10 && Object.keys(out).length < 2000, 'INPUT_LIMIT');
  if (Array.isArray(v)) {
    check(v.length > 0 && v.length <= 100);
    v.forEach((x, i) => put(out, k + '.' + (i + 1), x, level + 1));
  } else if (v && typeof v === 'object') {
    for (const [sub, val] of Object.entries(v)) {
      check(
        /^[a-zA-Z][\w]{0,80}$/.test(sub) && (nameOK(sub) || sub === 'RegionID' || sub === 'RegionId'),
      );
      put(out, k + '.' + sub, val, level + 1);
    }
  } else {
    check(['string', 'number', 'boolean'].includes(typeof v) && !Object.hasOwn(out, k));
    if (typeof v === 'string') check(!/^\s*(?:@|--|file:)|[\x00]/i.test(v));
    out[k] = v;
  }
}
export function prepareLocal(obj, schema, region) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).length <= 150);
  const meta = new Map(schema.map((p) => [p.name, p]));
  const file = Object.create(null),
    header = [];
  for (const k of Object.keys(obj)) {
    const p = meta.get(k);
    check(p && nameOK(k) && !generated(p) && !regionKeys.has(k), 'RESERVED_FIELD');
  }
  for (const p of schema) {
    const k = p.name;
    let v = Object.hasOwn(obj, k) ? obj[k] : undefined;
    if (regionKeys.has(k) && p.type === 'string') v = region;
    if (generated(p) || (p.required && p.location === 'header' && k === 'X-Request-Id'))
      v = randomUUID();
    if (v === undefined) {
      check(!p.required && p.location !== 'path', 'MISSING_PARAMETER');
      continue;
    }
    if (p.location === 'header') {
      check(
        ['workspace', 'Idempotency-Key', 'requestId', 'X-Request-Id'].includes(k) &&
          typeof v === 'string' &&
          /^[a-zA-Z0-9][\w-]{0,95}$/.test(v),
        'UNSUPPORTED_HEADER',
      );
      header.push('--header', k + '=' + v);
      continue;
    }
    if (p.location === 'host')
      check(typeof v === 'string' && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(v));
    if (p.location === 'path')
      check(/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,200}$/.test(String(v)) && !String(v).includes('..'));
    if (p.serialization === 'repeatList' && p.type === 'array') check(Array.isArray(v));
    else if (v !== null && typeof v === 'object') v = JSON.stringify(v);
    put(file, k, v);
  }
  return { file, header };
}
export async function isolateInput(prepared, action) {
  const dir = await mkdtemp(join(tmpdir(), 'aliyun-user-'));
  try {
    const file = join(dir, 'input.json');
    const payload = JSON.stringify(prepared.file);
    check(Buffer.byteLength(payload) < 1048576, 'INPUT_LIMIT');
    await writeFile(file, payload, { flag: 'wx', mode: 0o600 });
    const argv = [
      ...prepared.header,
      ...(Object.keys(prepared.file).length ? ['--cli-input-json', file] : []),
    ];
    return await action(argv);
  } finally {
    await rm(dir, { force: true, recursive: true, maxRetries: 5 });
  }
}
