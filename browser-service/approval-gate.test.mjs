// Mocked unit tests for the server-side approval gate. The client flags approved and expectLabel are never honoured.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApprovalStore, hashValue } from './approval-tokens.mjs';
import { gateAction } from './approval-gate.mjs';

const publish = { tag: 'button', type: '', label: 'Publish', index: 0, pathHash: 'path-a' };
const base = { userId: 'user-a', sessionId: 's1' };
const fresh = () => createApprovalStore();

test('a client approved:true flag with no server token never performs a consequential action', () => {
  const store = fresh();
  const held = gateAction({ store, ...base, action: 'click', target: publish, approved: true, approvalToken: undefined });
  assert.equal(held.needsApproval, true);
  assert.equal(held.approvalLabel, 'Publish');
  assert.match(held.approvalToken, /^[A-Za-z0-9_-]{40,}$/);
});

test('a made-up token never authorises an action', () => {
  const store = fresh();
  const held = gateAction({ store, ...base, action: 'click', target: publish, approvalToken: 'made-up-token-value' });
  assert.equal(held.needsApproval, true);
});

test('the issued token authorises exactly one execution of the same target', () => {
  const store = fresh();
  const first = gateAction({ store, ...base, action: 'click', target: publish });
  assert.equal(gateAction({ store, ...base, action: 'click', target: publish, approvalToken: first.approvalToken }), null);
  const replay = gateAction({ store, ...base, action: 'click', target: publish, approvalToken: first.approvalToken });
  assert.equal(replay.needsApproval, true, 'replay asks again');
  assert.notEqual(replay.approvalToken, first.approvalToken);
});

test('a token for a changed control, a different action, or a different user is refused', () => {
  const store = fresh();
  const { approvalToken } = gateAction({ store, ...base, action: 'click', target: publish });
  assert.equal(gateAction({ store, ...base, action: 'click', target: { ...publish, label: 'Delete' }, approvalToken }).needsApproval, true);
  assert.equal(gateAction({ store, ...base, action: 'type', target: publish, approvalToken }).needsApproval, true);
  assert.equal(gateAction({ store, userId: 'user-b', sessionId: 's1', action: 'click', target: publish, approvalToken }).needsApproval, true);
});

test('the value typed is bound: the approved text cannot be swapped for another', () => {
  const store = fresh();
  const field = { tag: 'input', type: 'text', label: 'Email address', index: 1, pathHash: 'p' };
  const first = gateAction({ store, ...base, action: 'type', target: { ...field, valueHash: hashValue('a@example.test') } });
  const swapped = gateAction({ store, ...base, action: 'type', target: { ...field, valueHash: hashValue('b@example.test') }, approvalToken: first.approvalToken });
  assert.equal(swapped.needsApproval, true);
});

test('the option chosen is bound: approval for one option does not cover another', () => {
  const store = fresh();
  const select = { tag: 'select', type: '', label: 'Plan', index: 3, pathHash: 'p' };
  const first = gateAction({ store, ...base, action: 'select_option', target: { ...select, option: 'Delete account' }, text: 'Delete account' });
  const other = gateAction({ store, ...base, action: 'select_option', target: { ...select, option: 'Remove account' }, text: 'Remove account', approvalToken: first.approvalToken });
  assert.equal(other.needsApproval, true);
});

test('passwords and files always go to the person, and point clicks keep their approval rule', () => {
  const store = fresh();
  assert.equal(gateAction({ store, ...base, action: 'type', target: { tag: 'input', type: 'password', label: 'Password' } }).needsHuman, true);
  assert.equal(gateAction({ store, ...base, action: 'type', target: { tag: 'input', type: 'file', label: 'Upload' } }).needsHuman, true);
  const pointPassword = gateAction({ store, ...base, action: 'click_at', target: { tag: 'input', type: 'password', label: 'Password' }, secretsForPerson: false });
  assert.equal(pointPassword.needsApproval, true, 'existing point-click rule is preserved');
});

test('ordinary controls and text fields proceed without an approval', () => {
  const store = fresh();
  assert.equal(gateAction({ store, ...base, action: 'click', target: { tag: 'button', label: 'Search' } }), null);
  assert.equal(gateAction({ store, ...base, action: 'type', target: { tag: 'input', type: 'text', label: 'Name' } }), null);
});

test('when the pending cap is reached the action is refused for the person, not performed', () => {
  const store = createApprovalStore({ maxPerUser: 1 });
  gateAction({ store, ...base, action: 'click', target: publish });
  const held = gateAction({ store, ...base, action: 'click', target: { ...publish, label: 'Send' } });
  assert.equal(held.needsHuman, true);
  assert.equal(held.approvalToken, undefined);
});

test('the approval result carries the token only in approvalToken, not in its text', () => {
  const store = fresh();
  const held = gateAction({ store, ...base, action: 'click', target: publish });
  const { approvalToken, ...rest } = held;
  assert.equal(JSON.stringify(rest).includes(approvalToken), false);
  assert.equal(rest.reason.includes(approvalToken), false);
  assert.equal(rest.approvalLabel.includes(approvalToken), false);
});
