import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUserStartGate } from './session-start-lock.mjs';

test('concurrent starts for one user share a single in-flight start', async () => {
  const run = createUserStartGate();
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const start = async () => { calls += 1; await gate; return 'session-1'; };
  const first = run('user-a', start);
  const second = run('user-a', start);
  await Promise.resolve();
  assert.equal(calls, 1);
  release();
  assert.deepEqual(await Promise.all([first, second]), ['session-1', 'session-1']);
  assert.equal(calls, 1);
});

test('different users may start independently', async () => {
  const run = createUserStartGate();
  const [a, b] = await Promise.all([run('a', async () => 'a'), run('b', async () => 'b')]);
  assert.deepEqual([a, b], ['a', 'b']);
});
