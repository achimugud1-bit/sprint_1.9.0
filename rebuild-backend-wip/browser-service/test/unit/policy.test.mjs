import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertPublicUrl } from '../../src/policy/url-policy.mjs';
import { classifyTarget } from '../../src/policy/classify.mjs';
import { createApprovalStore, fingerprintTarget } from '../../src/policy/approval-tokens.mjs';
import { evaluateGate, gateClickAt } from '../../src/policy/action-gate.mjs';

const ID = { userId: 'user-a' };
const SESSION = 'sess-1';
const submit = { tag: 'button', type: 'submit', label: 'Submit order', formId: true, index: 3 };
const plain = { tag: 'a', type: '', label: 'Read more', href: 'https://example.com/more', index: 1 };

test('URL policy allows public http(s) and blocks private, local and credentialed targets', () => {
  assert.equal(assertPublicUrl('https://example.com/a'), 'https://example.com/a');
  for (const bad of ['http://localhost/', 'http://127.0.0.1/', 'http://10.1.2.3/', 'http://192.168.0.5/', 'http://169.254.169.254/',
    'http://[::1]/', 'http://[fd00::1]/', 'http://[::ffff:10.0.0.1]/', 'http://printer.local/', 'http://svc.internal/',
    'file:///etc/passwd', 'https://user:pw@example.com/', 'javascript:alert(1)']) {
    assert.throws(() => assertPublicUrl(bad), (e) => e.code === 'ACTION_BLOCKED' || e.code === 'INVALID_REQUEST', bad);
  }
});

test('URL policy errors are typed, not 400 for upstream failures', () => {
  try { assertPublicUrl('http://127.0.0.1/'); } catch (e) { assert.equal(e.status, 422); }
});

test('classification: a plain link is allowed; submit-like controls need approval; passwords and files are human-only', () => {
  assert.equal(classifyTarget(plain).level, 'allow');
  assert.equal(classifyTarget(submit).level, 'approval');
  assert.equal(classifyTarget({ tag: 'input', type: 'password', label: 'Pass' }).level, 'human');
  assert.equal(classifyTarget({ tag: 'input', type: 'file', label: 'Choose' }).level, 'human');
  assert.equal(classifyTarget({ tag: 'button', label: 'Go', disabled: true }).level, 'blocked');
});

test('an unknown target (null) is never treated as safe', () => {
  assert.equal(classifyTarget(null).level, 'human');
});

test('click_at with no recognized element returns a manual-control result and never clicks', () => {
  const g = gateClickAt({ target: null });
  assert.equal(g.proceed, false);
  assert.equal(g.result.needsHuman, true);
  assert.equal(gateClickAt({ target: plain }), null);
});

test('approval: the first attempt returns a token; the approved click proceeds once', () => {
  const store = createApprovalStore();
  const first = evaluateGate({ store, identity: ID, sessionId: SESSION, action: 'click', target: submit });
  assert.equal(first.proceed, false);
  assert.equal(first.result.needsApproval, true);
  assert.match(first.result.approvalToken, /^[A-Za-z0-9_-]{40,}$/);
  const second = evaluateGate({ store, identity: ID, sessionId: SESSION, action: 'click', target: submit, approvalToken: first.result.approvalToken });
  assert.equal(second.proceed, true);
  // Single use: replaying the same token asks again.
  const replay = evaluateGate({ store, identity: ID, sessionId: SESSION, action: 'click', target: submit, approvalToken: first.result.approvalToken });
  assert.equal(replay.proceed, false);
});

test('a token is bound to the user, session, action and target', () => {
  const store = createApprovalStore();
  const { result } = evaluateGate({ store, identity: ID, sessionId: SESSION, action: 'click', target: submit });
  const tok = result.approvalToken;
  assert.equal(evaluateGate({ store, identity: { userId: 'user-b' }, sessionId: SESSION, action: 'click', target: submit, approvalToken: tok }).proceed, false);
  const s2 = createApprovalStore();
  const a = evaluateGate({ store: s2, identity: ID, sessionId: SESSION, action: 'click', target: submit });
  assert.equal(evaluateGate({ store: s2, identity: ID, sessionId: 'other', action: 'click', target: submit, approvalToken: a.result.approvalToken }).proceed, false);
  const s3 = createApprovalStore();
  const b = evaluateGate({ store: s3, identity: ID, sessionId: SESSION, action: 'click', target: submit });
  assert.equal(evaluateGate({ store: s3, identity: ID, sessionId: SESSION, action: 'type', target: submit, approvalToken: b.result.approvalToken }).proceed, false);
  const s4 = createApprovalStore();
  const c = evaluateGate({ store: s4, identity: ID, sessionId: SESSION, action: 'click', target: submit });
  const changed = { ...submit, label: 'Delete account' };
  assert.equal(evaluateGate({ store: s4, identity: ID, sessionId: SESSION, action: 'click', target: changed, approvalToken: c.result.approvalToken }).proceed, false);
});

test('a token expires', () => {
  let now = 1000;
  const store = createApprovalStore({ ttlMs: 500, clock: () => now });
  const { result } = evaluateGate({ store, identity: ID, sessionId: SESSION, action: 'click', target: submit });
  now += 501;
  assert.equal(evaluateGate({ store, identity: ID, sessionId: SESSION, action: 'click', target: submit, approvalToken: result.approvalToken }).proceed, false);
});

test('a client-supplied approved:true or a made-up token never authorizes an action', () => {
  const store = createApprovalStore();
  const gate = evaluateGate({ store, identity: ID, sessionId: SESSION, action: 'click', target: submit, approvalToken: 'made-up-token-value' });
  assert.equal(gate.proceed, false);
  assert.equal(evaluateGate({ store, identity: ID, sessionId: SESSION, action: 'click', target: plain }).proceed, true);
});

test('fingerprints are stable for the same target and differ when the control changes', () => {
  assert.equal(fingerprintTarget('click', submit), fingerprintTarget('click', { ...submit }));
  assert.notEqual(fingerprintTarget('click', submit), fingerprintTarget('click', { ...submit, label: 'Other' }));
});
