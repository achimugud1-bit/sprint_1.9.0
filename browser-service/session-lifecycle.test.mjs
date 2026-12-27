import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanupOwnedRecords, logBrowserActionDuration, pruneStaleMarkers, registerSessionSafely, resolveOwnedStop } from './session-lifecycle.mjs';

const identity = { userId: 'user-a' };

test('registration failure stops only the exact newly-created session', async () => {
  const stopped = [];
  const result = await registerSessionSafely({
    sessionId: 'new-session-only',
    register: async () => { throw new Error('database secret response'); },
    stop: async (sessionId) => { stopped.push(sessionId); return true; },
  });
  assert.equal(result.registered, false);
  assert.equal(result.stopped, true);
  assert.deepEqual(stopped, ['new-session-only']);
});

test('registration failure warns through an unconfirmed stop outcome', async () => {
  const result = await registerSessionSafely({ register: async () => { throw Error('offline'); }, stop: async () => false });
  assert.equal(result.registered, false);
  assert.equal(result.stopped, false);
});

test('orphan cleanup continues after one record fails', async () => {
  const attempted = [];
  const failed = await cleanupOwnedRecords({
    records: [{ session_id: 'one' }, { session_id: 'two' }, { session_id: 'three' }],
    isLocallyTracked: () => false,
    stopRecord: async (record) => { attempted.push(record.session_id); if(record.session_id==='one') throw Error('provider failure'); return record.session_id==='three'; },
  });
  assert.deepEqual(attempted, ['one', 'two', 'three']);
  assert.equal(failed, 2);
});

test('cleanup_failed orphan is retried through the same stop routine', async () => {
  const retried = [];
  const failed = await cleanupOwnedRecords({
    records: [{ session_id: 'retry-me', status: 'cleanup_failed' }],
    isLocallyTracked: () => false,
    stopRecord: async (record) => { retried.push(record.session_id); return true; },
  });
  assert.deepEqual(retried, ['retry-me']);
  assert.equal(failed, 0);
});

test('registry outage permits stop only for the matching in-memory owner', async () => {
  let lookedUp = 0;
  const result = await resolveOwnedStop({
    identity, sessionId: 'local-session', lookup: async () => { lookedUp++; throw Error('registry offline'); },
    getLocal: () => ({ userId: 'user-a' }),
  });
  assert.equal(lookedUp, 1);
  assert.equal(result.registryUnavailable, true);
  assert.equal(result.state.userId, 'user-a');
  await assert.rejects(resolveOwnedStop({
    identity, sessionId: 'other-session', lookup: async () => { throw Error('registry offline'); },
    getLocal: () => ({ userId: 'user-b' }),
  }), /registry offline/);
});

test('cleanup_failed is a manually stoppable owned state', async () => {
  const result = await resolveOwnedStop({
    identity, sessionId: 'retry', lookup: async () => ({ user_id: 'user-a', status: 'cleanup_failed' }),
    getLocal: () => null,
  });
  assert.equal(result.registryUnavailable, false);
  assert.equal(result.state, null);
});

test('action logging contains duration only, never request or page secrets', () => {
  const entries = [];
  logBrowserActionDuration((message) => entries.push(message), 23);
  assert.deepEqual(entries, ['browser action 23 ms']);
  assert.doesNotMatch(entries.join(' '), /password|token|secret|page text/i);
});

test('stale markers are pruned only when the registry no longer lists the session', () => {
  const stoppedStore = new Map([
    ['user-a:still-listed', true],
    ['user-a:already-stopped', true],
    ['user-a:row-absent', true],
    ['user-b:other-user-listed-elsewhere', true],
  ]);
  const removed = pruneStaleMarkers({
    userId: 'user-a',
    records: [{ session_id: 'still-listed', status: 'cleanup_failed' }],
    stoppedStore,
  });
  assert.equal(removed, 2);
  assert.deepEqual([...stoppedStore.keys()].sort(), ['user-a:still-listed', 'user-b:other-user-listed-elsewhere']);
});

test('marker pruning ignores malformed records and leaves an empty store empty', () => {
  const stoppedStore = new Map();
  assert.equal(pruneStaleMarkers({ userId: 'user-a', records: [null, {}, { session_id: 7 }], stoppedStore }), 0);
  assert.equal(stoppedStore.size, 0);
});
