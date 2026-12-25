import { check, validText } from './catalog.mjs';
import { clean, isPrivate } from './results.mjs';

const functions = new Set(
  'count sum min max avg round floor ceil abs nullif ifnull coalesce length char_length lower upper substring substr concat date date_format year month day hour minute unix_timestamp from_unixtime now current_date cast trim if in and or not exists where having on as over rank row_number dense_rank lag lead first_value last_value left right substring_index date_sub date_add datediff timestampdiff hour dayofweek week monthname json_extract json_unquote json_length group_concat format greatest least cos sin sqrt abs mod lower upper case when'.split(
    ' ',
  ),
);
const logFunctions = new Set(
  'approx_distinct approx_percentile date_trunc time_series time_series_format date_parse try_cast json_extract_scalar regexp_like split_part date_diff date_add to_unixtime approx_distinct regexp_extract json_extract histogram count_if max_by min_by date_format cardinality array_agg arbitrary'.split(
    ' ',
  ),
);
const unsafe =
  /^(?:update|insert|delete|replace|upsert|merge|create|alter|drop|truncate|rename|into|out(?:file|put)|dumpfile|load|load_file|do|exec(?:ute)?|prepare|deallocate|call|grant|revoke|lock|unlock|for|share|procedure|sleep|benchmark|get_lock|release_lock|handler|flush|set|use|show|sql_calc_found_rows|sql_buffer_result|sql_no_cache|high_priority|straight_join|returning|copy|union|intersect|except|minus|offset|fetch|lateral|values|table|window|recursive|stream|pivot|external|file|attach|analyze|collate|binary|convert|using|force|outfile|extractvalue|updatexml|sys|mysql|information_schema|performance_schema)$/i;

// Accept a deliberately small dialect common to MySQL/PolarDB and SLS. Quoted strings
// cannot escape their delimiter. Qualified column names are allowed, schema-qualified tables are not.
export function boundedSelect(input, limit = 20, logs = false, offset = 0, exporting = false) {
  const requireSQL = (ok) =>
    check(
      ok,
      'UNSAFE_SQL',
      '仅接受单条受限 SELECT，禁止注释、多语句、跨库、锁、文件、私有字段和未列入清单的函数。',
    );
  requireSQL(
    typeof input === 'string' &&
      input.length > 0 &&
      input.length <= 10000 &&
      Number.isInteger(limit) &&
      limit > 0 &&
      limit <= (exporting ? 10000 : 1000) &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      offset <= 1000000,
  );
  const sql = input.trim().replace(/;$/, '').trim();
  requireSQL(!/[;\\#@|\x00-\x08\x0b-\x1f\x7f]|--|\/\*|\*\//.test(sql) && clean(sql) === sql);
  const re =
    /\s+|'(?:[^'\r\n]|'')*'|[0-9]+(?:\.[0-9]+)?|[A-Za-z_][A-Za-z0-9_]*|[\x60][A-Za-z_][A-Za-z_0-9]*[\x60]|[().,=<>!+*/%\-]/y;
  const tokens = [];
  let pos = 0;
  while (pos < sql.length) {
    re.lastIndex = pos;
    const m = re.exec(sql);
    requireSQL(m && tokens.length < 1800);
    pos = re.lastIndex;
    if (m[0].trim()) tokens.push(m[0].toLowerCase());
  }
  const cte = tokens[0] === 'with' && !logs;
  requireSQL((tokens[0] === 'select' || cte) && tokens.length > 1);
  if (cte) requireSQL(tokens[2] === 'as' && tokens[3] === '(' && tokens[4] === 'select');
  const context = [{ select: !cte, source: false }];
  const ident = (x) => /^(?:[a-z_]\w*|[\x60][a-z_]\w*[\x60])$/.test(x || '');
  let depth = 0,
    statements = 0,
    cap = limit;
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i],
      next = tokens[i + 1],
      key = t.replaceAll('\x60', '');
    if (t === '(') {
      requireSQL(++depth <= 12);
      context[depth] = { select: false, source: false };
      continue;
    }
    if (t === ')') {
      requireSQL(--depth >= 0);
      continue;
    }
    const frame = context[depth],
      prev = tokens[i - 1];
    if (t === 'select') {
      requireSQL(
        !logs &&
          !frame.select &&
          ((depth === 0 && cte && prev === ')') || (depth > 0 && prev === '(')) &&
          ++statements <= 12,
      );
      frame.select = true;
      continue;
    }
    if (t === 'with') requireSQL(false);
    if (t === '.') {
      requireSQL(
        !logs &&
          ident(prev) &&
          (ident(next) || next === '*') &&
          tokens[i - 2] !== '.' &&
          tokens[i + 2] !== '(' &&
          tokens[i + 2] !== '.',
      );
      continue;
    }
    if (t === 'limit') {
      requireSQL(
        depth === 0 &&
          i + 2 === tokens.length &&
          /^\d{1,3}$/.test(next) &&
          Number(next) > 0 &&
          Number(next) <= limit,
      );
      cap = Number(next);
      break;
    }
    if (t === 'from' || t === 'join') {
      requireSQL(
        !logs &&
          frame.select &&
          (t === 'from' ? !frame.from : frame.from) &&
          ((ident(next) && tokens[i + 2] !== '.' && tokens[i + 2] !== '(') ||
            (next === '(' && tokens[i + 2] === 'select')),
      );
      frame.source = true;
      frame.from = true;
      continue;
    }
    if (['where', 'having', 'order', 'group'].includes(t)) frame.source = false;
    if (frame.source && t === ',') requireSQL(false);
    if (t === '*' && logs)
      requireSQL(tokens[i - 1] === '(' && tokens[i - 2] === 'count' && next === ')');
    if (!/^[a-z_\x60]/.test(t)) continue;
    requireSQL(!unsafe.test(key) && key !== 'select' && !isPrivate(key));
    if (next === '(')
      requireSQL((functions.has(t) || (logs && logFunctions.has(t))) && !t.includes('\x60'));
  }
  requireSQL(!depth && context[0].select);
  const bounded = tokens.at(-2) === 'limit' ? sql : sql + ' LIMIT ' + cap;
  return { sql: bounded + (offset ? ' OFFSET ' + offset : ''), limit: cap };
}

export async function queryLogs(cli, scope, a) {
  const { project, logstore, from, to, search = '*', sql, fields, limit = 20, offset = 0 } = a;
  check(
    /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(project) &&
      /^[a-z0-9][a-z0-9_-]{1,61}[a-z0-9]$/.test(logstore),
    'INVALID_LOGSTORE',
  );
  check(to > from && to - from <= 604800, 'INVALID_WINDOW', '请使用最多 7 天的秒级时间窗。');
  check(
    validText(search) && clean(search) === search && !/[|;\\]/.test(search),
    'INVALID_SEARCH',
    '检索与 SQL 分开传入，请勿提供任何密钥。',
  );
  check(
    sql ? offset === 0 && !fields : fields?.length && fields.every((k) => !isPrivate(k)),
    'INVALID_FIELDS',
    '检索日志时明确指定非敏感 fields。分析 SQL 使用自身投影，不能指定 offset。',
  );
  check(!a.sql_offset || sql, 'INVALID_OFFSET');
  const select = sql ? boundedSelect(sql, limit, true, a.sql_offset ?? 0) : null;
  const query = select ? search + ' | ' + select.sql : search;
  const body = { from, to, query, line: select?.limit ?? limit, offset, reverse: true };
  const { data, meta } = await cli.request(scope, 'sls GetLogsV2', [
    '--project',
    project,
    '--logstore',
    logstore,
    '--body',
    JSON.stringify(body),
  ]);
  check(Array.isArray(data) && typeof meta?.progress === 'string', 'BAD_LOG_RESPONSE');
  const rows = data.slice(0, body.line).map((row) => {
    check(row && typeof row === 'object' && !Array.isArray(row), 'BAD_LOG_RESPONSE');
    const keys = fields || Object.keys(row).filter((k) => !['__source__', '__time__'].includes(k));
    return clean(Object.fromEntries(keys.filter((k) => Object.hasOwn(row, k)).map((k) => [k, row[k]])));
  });
  check(
    !rows.length || rows.some((r) => Object.keys(r).length),
    'FIELDS_NOT_FOUND',
    '本页未返回指定字段，请检查索引和投影。',
  );
  return {
    ...scope,
    project,
    logstore,
    from,
    to,
    analysis: !!sql,
    progress: clean(meta.progress),
    complete: meta.progress.toLowerCase() === 'complete' && meta.isAccurate !== false,
    limit: body.line,
    returned: rows.length,
    ...(rows.length === body.line
      ? sql
        ? { next_sql_offset: (a.sql_offset ?? 0) + body.line }
        : { next_offset: offset + body.line }
      : {}),
    limit_reached: data.length >= body.line,
    rows,
  };
}
