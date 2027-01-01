// Mocked unit tests for the approval token store and fingerprints. No browser, no network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApprovalStore, fingerprintTarget, hashValue, MAX_PENDING_PER_USER } from './approval-tokens.mjs';

const target = { tag: 'button', type: '', label: 'Publish', index: 2, pathHash: 'p1' };
const fp = (t = target, action = 'click') => fingerprintTarget(action, t);
const binding = (over = {}) => ({ userId: 'user-a', sessionId: 's1', action: 'click', fingerprint: fp(), ...over });

function clocked(ttlMs = 1000) {
  let now = 1_000_000;
  const store = createApprovalStore({ ttlMs, clock: () => now, random: (() => { let n = 0; return () => `tok-${++n}-${'x'.repeat(40)}`; })() });
  return { store, advance: (ms) => { now += ms; } };
}

test('a fresh token is issued with a long random value and is consumed exactly once', () => {
  const { store } = clocked();
  const issued = store.issue(binding());
  assert.ok(issued.token.length >= 40);
  assert.equal(store.size, 1);
  assert.equal(store.consume({ ...binding(), token: issued.token }), true);
  assert.equal(store.consume({ ...binding(), token: issued.token }), false, 'replay is refused');
  assert.equal(store.size, 0);
});

test('a token is refused for another user, another session, another action, or a changed target', () => {
  const { store } = clocked();
  const probe = (over) => store.consume({ ...binding(over), token: store.issue(binding()).token });
  assert.equal(probe({ userId: 'user-b' }), false);
  assert.equal(probe({ sessionId: 's2' }), false);
  assert.equal(probe({ action: 'type' }), false);
  assert.equal(probe({ fingerprint: fingerprintTarget('click', { ...target, label: 'Delete' }) }), false);
});

test('a refused binding also burns the token, so it cannot be probed and retried', () => {
  const { store } = clocked();
  const { token } = store.issue(binding());
  assert.equal(store.consume({ ...binding({ userId: 'user-b' }), token }), false);
  assert.equal(store.consume({ ...binding(), token }), false, 'the owner cannot use it after a refused probe');
});

test('an unknown, empty, non-string, or oversized token is refused', () => {
  const { store } = clocked();
  store.issue(binding());
  for (const token of [undefined, null, '', 42, { token: 'x' }, 'not-issued', 'a'.repeat(129)]) {
    assert.equal(store.consume({ ...binding(), token }), false, String(token));
  }
});

test('an expired token is refused and removed', () => {
  const { store, advance } = clocked(1000);
  const { token } = store.issue(binding());
  advance(1000);
  assert.equal(store.consume({ ...binding(), token }), false);
  assert.equal(store.size, 0);
});

test('two consumptions of one token in the same tick: only the first wins', async () => {
  const { store } = clocked();
  const { token } = store.issue(binding());
  const attempts = await Promise.all([
    Promise.resolve().then(() => store.consume({ ...binding(), token })),
    Promise.resolve().then(() => store.consume({ ...binding(), token })),
  ]);
  assert.deepEqual(attempts.sort(), [false, true]);
});

test('revoking a session removes its pending tokens and leaves other sessions alone', () => {
  const { store } = clocked();
  const kept = store.issue(binding({ sessionId: 's2' }));
  store.issue(binding({ sessionId: 's1' }));
  store.revokeSession('s1');
  assert.equal(store.size, 1);
  assert.equal(store.consume({ ...binding({ sessionId: 's2' }), token: kept.token }), true);
});

test('pending tokens are capped per user, and the cap refuses instead of evicting', () => {
  const { store } = clocked();
  const first = store.issue(binding());
  for (let i = 1; i < MAX_PENDING_PER_USER; i++) assert.ok(store.issue(binding({ fingerprint: `f${i}` })));
  assert.equal(store.issue(binding({ fingerprint: 'overflow' })), null, 'the cap refuses a new token');
  assert.equal(store.consume({ ...binding(), token: first.token }), true, 'an existing pending token is not evicted');
  assert.ok(store.issue(binding({ userId: 'user-b' })), 'another user is unaffected by this user\'s cap');
});

test('the total cap refuses new tokens for everyone', () => {
  let n = 0;
  const store = createApprovalStore({ maxTotal: 2, random: () => `t${++n}`.padEnd(43, 'z') });
  assert.ok(store.issue(binding({ userId: 'a' })));
  assert.ok(store.issue(binding({ userId: 'b' })));
  assert.equal(store.issue(binding({ userId: 'c' })), null);
});

test('the fingerprint changes when the control, its DOM path, the value, or the option changes', () => {
  assert.equal(fp(), fp({ ...target }), 'the same control has the same fingerprint');
  assert.equal(fp(), fp({ ...target, label: '  PUBLISH ' }), 'label is normalised, not the control');
  assert.notEqual(fp(), fp({ ...target, label: 'Delete' }));
  assert.notEqual(fp(), fp({ ...target, pathHash: 'p2' }), 'a different DOM path is a different control');
  assert.notEqual(fp(), fp({ ...target, index: 3 }));
  assert.notEqual(fp(target, 'type'), fp(target, 'click'));
  const typed = { ...target, valueHash: hashValue('a@example.test') };
  assert.notEqual(fp(typed), fp({ ...target, valueHash: hashValue('b@example.test') }), 'the typed value is bound');
  assert.notEqual(fp({ ...target, option: 'Delete account' }), fp({ ...target, option: 'Remove account' }), 'the option is bound');
});

test('hashValue never returns the value itself', () => {
  const secret = 'correct horse battery staple';
  assert.equal(hashValue(secret).includes('horse'), false);
  assert.equal(hashValue(secret), hashValue(secret));
});
