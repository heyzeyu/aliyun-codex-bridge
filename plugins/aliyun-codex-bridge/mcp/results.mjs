import { check } from './problem.mjs';
const privateKey =
  /passwordhash|asymmetricplaintext|secretvalue|apikeyvalue|password|passwd|passphrase|secret|token|cookie|authorization|credential|signature|accesskey|privatekey|keymaterial|clientkey|securitykey|apikey|userdata|kubeconfig|downloadurl|connectionstring|connectionuri|signedurl|webhook|phone|mobile|email|headers?|certificatebody|publickey|accountid|ownerid|principalid|username|contactname|environ(?:ment)?variables|requestbody|responsebody|accesskeyid|loginname|customdata|externalid/i;
export const isPrivate = (k) =>
  privateKey.test(k.replace(/[^a-z0-9]/gi, '')) ||
  /^(?:pwd|pass|auth|private|ak|sk|otp|jwt|pin|openaiapikey|sessionid|refresh|privatevalue|credentials?|salt|env|config(?:uration)?|dataKey|cipherText|plaintext|connection|rawheaders|accessid|cloudkey|identitycard|idcard|identitynumber|cardnumber|bankcard|ssn|rsa|sshkey|securekey|loginurl|signedlink|passcode|redirecturi)$/i.test(
    k.replace(/[^a-z0-9]/gi, ''),
  ) ||
  /密码|密钥|令牌|口令|手机号|身份证|银行卡|凭证/.test(k);
const privateText =
  /(?:https?|mysql|mongodb|redis|postgresql):\/\/[^\s]*[?@]|(?:access[_.-]?key(?:id|secret)?|auth(?:orization)?|passw(?:or)?d|sessionid|[a-z_-]*token|secret|api[_.-]?key|credential|cookie)["'\s\\]*[:=]|(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{12,}|LTAI[A-Za-z0-9]{8}|STS\.[A-Za-z0-9]{6}|AKIA[A-Z0-9]{12}|-----BEGIN |Bearer\s+\S+|[?&](?:Signature|x-oss-|token|accesskey|code|key)=|(?:password|passwd|secret|authorization|cookie|token|access_key|api_key|凭证|密钥)\s*["']?\s*[:=]|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[A-Za-z]{2,}|(?:^|\D)1[3-9]\d{9}(?=\D|$)|eyJ[\w-]+\.[\w-]+\.[\w-]+/i;
export function clean(input, depth = 0) {
  if (depth > 16) return '[depth limit]';
  if (Array.isArray(input)) return input.map((x) => clean(x, depth + 1));
  if (input && typeof input === 'object') {
    if (
      ['Key', 'key', 'Name', 'name', 'TagKey'].some(
        (k) => typeof input[k] === 'string' && isPrivate(input[k]),
      )
    )
      return '[private field]';
    const out = Object.create(null);
    for (const [k, v] of Object.entries(input)) {
      if (['__proto__', 'constructor', 'prototype'].includes(k) || isPrivate(k) || privateText.test(k))
        continue;
      out[k] = clean(v, depth + 1);
    }
    return out;
  }
  if (typeof input === 'string') {
    if (privateText.test(input) || /https?:\/\/[^\s]*[?@]/i.test(input)) return '[private value]';
    return input.length > 10000 ? input.slice(0, 10000) + '…' : input;
  }
  return input;
}
const numberOf = (x) =>
  (typeof x === 'string' || typeof x === 'number') && /^\d{1,15}$/.test(String(x))
    ? Number(x)
    : undefined;
export function getPath(root, path) {
  return path.split('.').reduce((a, key) => (a && Object.hasOwn(a, key) ? a[key] : undefined), root);
}
export function countOf(raw, path) {
  if (path) return numberOf(getPath(raw, path));
  for (const k of [
    'TotalCount',
    'totalCount',
    'total_count',
    'TotalRecordCount',
    'total',
    'Total',
    'Data.TotalCount',
    'data.total',
    'page_info.total_count',
    'pageInfo.totalCount',
  ]) {
    const n = numberOf(getPath(raw, k));
    if (n !== undefined) return n;
  }
}
export function present(raw, params, view, fields, scalarOnly = false) {
  const total = countOf(raw);
  const page = numberOf(
    raw.PageNumber ??
      raw.PageNum ??
      raw.Data?.PageNum ??
      params.PageNumber ??
      params.PageNum ??
      params.page_number ??
      params.pageNumber,
  );
  const size = numberOf(
    raw.PageSize ??
      raw.PageRecordCount ??
      raw.Data?.PageSize ??
      params.PageSize ??
      params.size ??
      params.pageSize ??
      params.page_size,
  );
  const offset = numberOf(params.offset);
  const more =
    raw.NextToken || raw.nextToken || raw.next_token || raw.NextMarker || raw.Data?.NextToken
      ? true
      : total !== undefined && size && page
        ? page * size < total
        : total !== undefined && offset !== undefined && size
          ? offset + size < total
          : null;
  const stats = { total, page, page_size: size, offset, has_more: more };
  if (view === 'summary') return { stats };
  const result = clean(raw);
  // Project a small selection of fields inside result rows, even for nested RPC list envelopes.
  if (fields?.length) {
    const rows = [];
    function visit(obj) {
      if (!obj || typeof obj !== 'object') return;
      if (Array.isArray(obj)) {
        obj.forEach(visit);
        return;
      }
      const row = Object.fromEntries(
        fields
          .filter(
            (f) =>
              Object.hasOwn(obj, f) &&
              (!scalarOnly ||
                (!/context|content|payload|^body$|codebody|environment|config(?:uration)?(?:data)?$|connectionstring|sourcecode|^raw$|^script$|credential|private|^key$|^value$|securitykey|authinfo/i.test(
                  f,
                ) &&
                  (obj[f] === null || typeof obj[f] !== 'object'))),
          )
          .map((f) => [f, obj[f]]),
      );
      if (Object.keys(row).length) rows.push(row);
      else Object.values(obj).forEach(visit);
    }
    visit(result);
    check(
      rows.length || total === 0,
      'FIELDS_NOT_FOUND',
      '当前页找不到所选字段。请核对返回结构、字段大小写和分页位置，不能据此推断资源为空。',
    );
    return { stats, rows };
  }
  return { stats, data: result };
}
export function actualTarget(raw, policy, id, region, command) {
  if (policy.exact || policy.kind) {
    const hits = [];
    const walk = (v, depth = 0) => {
      if (!v || typeof v !== 'object' || depth > 12) return;
      if (
        Object.hasOwn(v, policy.id) &&
        String(v[policy.id]) === id &&
        (!v.RegionId || v.RegionId === region)
      )
        hits.push(v);
      for (const child of Object.values(v)) walk(child, depth + 1);
    };
    walk(raw);
    check(hits.length === 1, 'TARGET_MISMATCH', '回读未能唯一匹配该资源和地域。');
    return hits[0];
  }
  const obj =
    command === 'rds ModifyDBInstanceDescription'
      ? (raw.Items?.DBInstanceAttribute ?? raw.Items ?? [])[0]
      : raw;
  check(
    obj && String(obj[policy.id]) === id && (!obj.RegionId || obj.RegionId === region),
    'TARGET_MISMATCH',
    '回读的资源 ID 或地域不匹配，未能确认变更。',
  );
  return obj;
}
