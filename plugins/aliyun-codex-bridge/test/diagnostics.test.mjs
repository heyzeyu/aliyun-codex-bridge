import test from 'node:test';
import assert from 'node:assert/strict';
import { boundedSelect } from '../mcp/query.mjs';
import { validate } from '../mcp/tools.mjs';
import { cliProblem } from '../mcp/runtime.mjs';

test('local checks preserve policy and identify dialect, location and reason', () => {
  for (const [sql, logs, rule, position] of [
    ['SELECT count(*) FROM events', true, 'source', 17],
    ['  SELECT count(*) | more', true, 'characters', 19],
    ['select unknownfunc(1)', false, 'function', 8],
    ['select 1 limit 30', false, 'limit', 10],
    ['select 1 union select 2', false, 'protected_identifier', 10],
  ]) {
    assert.throws(() => boundedSelect(sql, 20, logs), e => {
      assert.equal(e.code, 'UNSAFE_SQL');
      assert.deepEqual(e.details, { source: 'local', dialect: logs ? 'SLS' : 'DMS', rule, position });
      assert.ok(!e.message.includes(sql));
      return true;
    });
  }
  assert.equal(boundedSelect('SELECT COUNT(*)', 20, true).limit, 20);
  assert.equal(boundedSelect('SELECT id FROM orders').limit, 20);
});

test('database filters, schema and provider diagnostics remain distinct', () => {
  assert.throws(() => validate('browse_aliyun_dms', { kind:'databases', env:'prod' }),
    e => e.code === 'INVALID_FILTER' && e.details.allowed.join() === 'instance_id,search');
  assert.throws(() => validate('browse_aliyun_dms', { kind:'instances', page:0 }),
    e => e.code === 'INVALID_ARGUMENT' && e.details.field === 'page');
  assert.equal(cliProblem('InvalidParameter').details.source, 'provider');
});
