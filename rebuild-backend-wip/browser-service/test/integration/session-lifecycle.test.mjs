import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSessionService, START_WINDOW_MS } from '../../src/sessions/service.mjs';
import { createMemoryRegistry, createFakeProvider, createFakeBrowser } from '../helpers/fakes.mjs';

const A = { userId: 'user-a', origin: 'https://abcdefgh.supabase.co', anonKey: 'k', accessToken: 't' };
const B = { userId: 'user-b', origin: 'https://abcdefgh.supabase.co', anonKey: 'k', accessToken: 't' };

function world({ clock = { now: 1_000_000 }, registry = createMemoryRegistry(), provider = createFakeProvider(), browser = createFakeBrowser() } = {}) {
  const service = createSessionService({ registry, provider, browser, clock: () => clock.now });
  return { service, registry, provider, browser, clock };
}

async function errorOf(promise) {
  try { await promise; } catch (e) { return e; }
  assert.fail('expected an error');
}

test('start creates an owned, active session and returns the contract shape', async () => {
  const w = world();
  const r = await w.service.start(A);
  assert.equal(r.status, 201);
  assert.match(r.body.sessionId, /^prov-/);
  assert.equal(r.body.liveViewUrl.startsWith('https://live/'), true);
  assert.equal(r.body.page.url, 'https://example.com/');
  assert.equal(w.registry.rows.length, 1);
  assert.equal(w.registry.rows[0].user_id, 'user-a');
  assert.equal(w.registry.rows[0].status, 'active');
});

test('a second start by the same user returns the running session without a new provider session', async () => {
  const w = world();
  const first = await w.service.start(A);
  const second = await w.service.start(A);
  assert.equal(second.body.sessionId, first.body.sessionId);
  assert.equal(w.provider.calls.filter(([k]) => k === 'create').length, 1);
});

test('concurrent starts by one user create exactly one provider session', async () => {
  const w = world();
  const [x, y] = await Promise.all([w.service.start(A), w.service.start(A)]);
  assert.equal(x.body.sessionId, y.body.sessionId);
  assert.equal(w.provider.calls.filter(([k]) => k === 'create').length, 1);
});

test('starts inside the per-user window are refused with RATE_LIMITED after the stop', async () => {
  const w = world();
  const first = await w.service.start(A);
  await w.service.stop(A, first.body.sessionId);
  const e = await errorOf(w.service.start(A));
  assert.equal(e.code, 'RATE_LIMITED');
  assert.equal(e.status, 429);
  w.clock.now += START_WINDOW_MS + 1;
  const again = await w.service.start(A);
  assert.notEqual(again.body.sessionId, first.body.sessionId);
});

test('owner isolation: another user cannot resume or stop a session, and gets the same 404 as a missing one', async () => {
  const w = world();
  const { body } = await w.service.start(A);
  const foreignGet = await errorOf(w.service.get(B, body.sessionId));
  const missingGet = await errorOf(w.service.get(B, 'does-not-exist'));
  assert.equal(foreignGet.code, 'SESSION_NOT_FOUND');
  assert.equal(foreignGet.status, 404);
  assert.deepEqual([foreignGet.code, foreignGet.status], [missingGet.code, missingGet.status]);
  const foreignStop = await errorOf(w.service.stop(B, body.sessionId));
  assert.equal(foreignStop.code, 'SESSION_NOT_FOUND');
  assert.equal(w.provider.calls.some(([k, id]) => k === 'stop' && id === body.sessionId), false);
  assert.equal(w.registry.rows[0].status, 'active');
});

test('get returns the page for the owner and refreshes the live view', async () => {
  const w = world();
  const { body } = await w.service.start(A);
  const r = await w.service.get(A, body.sessionId);
  assert.equal(r.body.sessionId, body.sessionId);
  assert.equal(r.body.page.title, 'Example');
});

test('restart: an owned registry row with no local state is a 409 conflict, never a misleading 404', async () => {
  const registry = createMemoryRegistry();
  const w1 = world({ registry });
  const { body } = await w1.service.start(A);
  // Simulate a process restart: new service, same durable registry.
  const w2 = world({ registry, provider: w1.provider });
  const e = await errorOf(w2.service.get(A, body.sessionId));
  assert.equal(e.code, 'SESSION_STATE_CONFLICT');
  assert.equal(e.status, 409);
});

test('restart: the next start reclaims the old owned session and creates a new one', async () => {
  const registry = createMemoryRegistry();
  const provider = createFakeProvider();
  const w1 = world({ registry, provider });
  const { body: old } = await w1.service.start(A);
  const w2 = world({ registry, provider, clock: { now: 9_999_999 } });
  const fresh = await w2.service.start(A);
  assert.notEqual(fresh.body.sessionId, old.sessionId);
  assert.equal(provider.calls.some(([k, id]) => k === 'stop' && id === old.sessionId), true);
  assert.equal(registry.rows.find((r) => r.session_id === old.sessionId).status, 'stopped');
  assert.equal(registry.rows.find((r) => r.session_id === fresh.body.sessionId).status, 'active');
});

test('restart reclaim never touches another user\'s session', async () => {
  const registry = createMemoryRegistry();
  const provider = createFakeProvider();
  const w1 = world({ registry, provider });
  const { body: bSession } = await w1.service.start(B);
  const w2 = world({ registry, provider, clock: { now: 9_999_999 } });
  await w2.service.start(A);
  assert.equal(provider.calls.some(([k, id]) => k === 'stop' && id === bSession.sessionId), false);
  assert.equal(registry.rows.find((r) => r.session_id === bSession.sessionId).status, 'active');
});

test('stop is idempotent: a repeated stop after success reports alreadyStopped and does not call the provider again', async () => {
  const w = world();
  const { body } = await w.service.start(A);
  const first = await w.service.stop(A, body.sessionId);
  assert.deepEqual(first.body, { ok: true });
  const stopsAfterFirst = w.provider.calls.filter(([k]) => k === 'stop').length;
  const second = await w.service.stop(A, body.sessionId);
  assert.deepEqual(second.body, { ok: true, alreadyStopped: true });
  assert.equal(w.provider.calls.filter(([k]) => k === 'stop').length, stopsAfterFirst);
  assert.equal(w.registry.rows[0].status, 'stopped');
});

test('a provider stop failure is 502 retryable, marks cleanup_failed, and a later retry succeeds', async () => {
  const provider = createFakeProvider();
  const w = world({ provider });
  const { body } = await w.service.start(A);
  provider.failStop = true;
  const e = await errorOf(w.service.stop(A, body.sessionId));
  assert.equal(e.code, 'UPSTREAM_UNAVAILABLE');
  assert.equal(e.status, 502);
  assert.equal(e.retryable, true);
  assert.equal(w.registry.rows[0].status, 'cleanup_failed');
  provider.failStop = false;
  const retry = await w.service.stop(A, body.sessionId);
  assert.deepEqual(retry.body, { ok: true });
  assert.equal(w.registry.rows[0].status, 'stopped');
});

test('a registry failure after a provider stop reports success with a warning, then reconciles once', async () => {
  const registry = createMemoryRegistry();
  const w = world({ registry });
  const { body } = await w.service.start(A);
  const realSet = registry.setStatus;
  registry.setStatus = async (identity, id, status) => {
    if (status === 'stopped') throw new Error('registry down');
    return realSet(identity, id, status);
  };
  const first = await w.service.stop(A, body.sessionId);
  assert.equal(first.body.ok, true);
  assert.match(first.body.warning, /marked stopped/);
  registry.setStatus = realSet;
  const second = await w.service.stop(A, body.sessionId);
  assert.deepEqual(second.body, { ok: true, alreadyStopped: true });
  assert.equal(registry.rows[0].status, 'stopped');
  assert.equal(w.provider.calls.filter(([k]) => k === 'stop').length, 1);
});

test('when ownership cannot be recorded, the new provider session is stopped and no orphan remains', async () => {
  const registry = createMemoryRegistry();
  registry.register = async () => { throw new Error('db down'); };
  const provider = createFakeProvider();
  const w = world({ registry, provider });
  const e = await errorOf(w.service.start(A));
  assert.equal(e.code, 'UPSTREAM_UNAVAILABLE');
  assert.equal(provider.live.size, 0);
});

test('an incomplete provider session is stopped and reported as a 502', async () => {
  const provider = createFakeProvider({ incomplete: true });
  const w = world({ provider });
  const e = await errorOf(w.service.start(A));
  assert.equal(e.code, 'UPSTREAM_UNAVAILABLE');
  assert.equal(provider.live.size, 0);
  assert.equal(w.registry.rows.length, 0);
});

test('a provider timeout on create is 504 and records nothing; create is attempted once (no retry)', async () => {
  const provider = createFakeProvider({ timeoutOnCreate: true });
  const w = world({ provider });
  const e = await errorOf(w.service.start(A));
  assert.equal(e.code, 'UPSTREAM_TIMEOUT');
  assert.equal(e.status, 504);
  assert.equal(provider.calls.filter(([k]) => k === 'create').length, 1);
  assert.equal(w.registry.rows.length, 0);
});

test('a marked stop keeps its marker while the registry is down, and reconciles without a second provider stop', async () => {
  const registry = createMemoryRegistry();
  const w = world({ registry });
  const { body } = await w.service.start(A);
  const realSet = registry.setStatus;
  registry.setStatus = async (identity, sid, status) => {
    if (status === 'stopped') throw new Error('registry down');
    return realSet(identity, sid, status);
  };
  const first = await w.service.stop(A, body.sessionId);
  assert.match(first.body.warning, /marked stopped/);
  const realGetAny = registry.getOwnedAny;
  registry.getOwnedAny = async () => { throw new Error('registry down'); };
  const e = await errorOf(w.service.stop(A, body.sessionId));
  assert.equal(e.code, 'UPSTREAM_UNAVAILABLE');
  assert.equal(e.retryable, true);
  registry.getOwnedAny = realGetAny;
  registry.setStatus = realSet;
  const third = await w.service.stop(A, body.sessionId);
  assert.deepEqual(third.body, { ok: true, alreadyStopped: true });
  assert.equal(registry.rows[0].status, 'stopped');
  assert.equal(w.provider.calls.filter(([k]) => k === 'stop').length, 1);
});
