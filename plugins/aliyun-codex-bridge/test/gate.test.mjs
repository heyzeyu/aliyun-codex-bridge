import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGate } from '../mcp/gate.mjs';

test('FIFO read admission is bounded and writes never wait or replay', async () => {
  const gate = createGate({ capacity: 1, backlog: 2 });
  assert.equal(gate.acquire(1, false), true);
  const a = gate.acquire(2, true);
  assert.equal(gate.acquire(3, false), false);
  const b = gate.acquire(4, true);
  assert.equal(gate.acquire(5, true), false);
  gate.release();
  assert.equal(await a, true);
  assert.equal(gate.acquire(6, false), false);
  gate.release();
  assert.equal(await b, true);
  gate.release();
  assert.equal(gate.acquire(7, false), true);
});

test('expired, cancelled and closed reads never take the next slot', async () => {
  const gate = createGate({ capacity: 1, waitMs: 10 });
  gate.acquire(1, true);
  const pending = gate.acquire(2, true);
  gate.cancel(2);
  assert.equal(await pending, false);
  assert.equal(await gate.acquire(3, true), false);
  const end = gate.acquire(4, true);
  gate.close();
  assert.equal(await end, false);
  gate.release();
  assert.equal(gate.acquire(5, true), true);
});
