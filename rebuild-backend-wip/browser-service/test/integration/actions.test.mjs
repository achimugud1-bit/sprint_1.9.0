import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAction, parseAction } from '../../src/browser/actions.mjs';
import { createApprovalStore } from '../../src/policy/approval-tokens.mjs';
import { createActionPort } from '../helpers/fakes.mjs';

const ID = { userId: 'user-a' };
const SESSION = 'sess-1';
const submit = { tag: 'button', type: 'submit', label: 'Submit order', formId: true, disabled: false };
const link = { tag: 'a', type: '', label: 'More info', href: 'https://example.com/info', formId: false, disabled: false };
const password = { tag: 'input', type: 'password', label: 'Password', formId: true, disabled: false };
const search = { tag: 'input', type: 'text', label: 'Search', formId: true, disabled: false };

// Hermetic by default: names resolve to a public test address and settle waits are skipped.
const PUBLIC_RESOLVER = async () => [{ address: '93.184.216.34', family: 4 }];
const noSettle = async () => {};
function run(port, store, body, handle = { elements: [] }, extra = {}) {
  return runAction({ port, store, identity: ID, sessionId: SESSION, handle, body, resolve: PUBLIC_RESOLVER, settle: noSettle, ...extra });
}
const performed = (port) => port.ops.filter(([op]) => !['elementAt', 'findText'].includes(op)).map(([op]) => op);

test('parseAction rejects unknown actions and bad fields with INVALID_REQUEST', () => {
  for (const body of [null, [], { action: 'eval' }, { action: 'click' }, { action: 'click_at', x: 'a', y: 1 },
    { action: 'navigate' }, { action: 'scroll', direction: 'sideways' }, { action: 'press_key', key: 'Ctrl+Shift+Del ;' }]) {
    assert.throws(() => parseAction(body), (e) => e.code === 'INVALID_REQUEST', JSON.stringify(body));
  }
});

test('a plain link click proceeds with no approval and returns the refreshed page', async () => {
  const port = createActionPort({ elements: [link] });
  const store = createApprovalStore();
  const r = await run(port, store, { action: 'click', index: 0 }, { elements: [link] });
  assert.deepEqual(performed(port), ['click']);
  assert.equal(r.page.title, 'Example');
});

test('a submit control needs approval; the approved retry with the issued token proceeds exactly once', async () => {
  const port = createActionPort({ elements: [submit] });
  const store = createApprovalStore();
  const handle = { elements: [submit] };
  const first = await run(port, store, { action: 'click', index: 0 }, handle);
  assert.equal(first.needsApproval, true);
  assert.equal(performed(port).length, 0);
  const second = await run(port, store, { action: 'click', index: 0, approvalToken: first.approvalToken }, handle);
  assert.equal(second.page.title, 'Example');
  assert.deepEqual(performed(port), ['click']);
  const third = await run(port, store, { action: 'click', index: 0, approvalToken: first.approvalToken }, handle);
  assert.equal(third.needsApproval, true);
  assert.equal(performed(port).length, 1);
});

test('a client approved:true flag without a server token never performs a consequential click', async () => {
  const port = createActionPort({ elements: [submit] });
  const r = await run(port, createApprovalStore(), { action: 'click', index: 0, approved: true, approvalToken: undefined }, { elements: [submit] });
  assert.equal(r.needsApproval, true);
  assert.equal(performed(port).length, 0);
});

test('click_at with no recognized element never clicks (the approval gap)', async () => {
  const port = createActionPort({ at: null });
  const r = await run(port, createApprovalStore(), { action: 'click_at', x: 10, y: 20 });
  assert.equal(r.needsHuman, true);
  assert.equal(performed(port).length, 0);
});

test('click_at on a sensitive control needs approval, bound to that point and element', async () => {
  const port = createActionPort({ at: () => submit });
  const store = createApprovalStore();
  const first = await run(port, store, { action: 'click_at', x: 10, y: 20 });
  assert.equal(first.needsApproval, true);
  const other = await run(port, store, { action: 'click_at', x: 11, y: 20, approvalToken: first.approvalToken });
  assert.equal(other.needsApproval, true);
  assert.equal(performed(port).length, 0);
  const again = await run(port, store, { action: 'click_at', x: 10, y: 20 });
  const ok = await run(port, store, { action: 'click_at', x: 10, y: 20, approvalToken: again.approvalToken });
  assert.equal(ok.page.title, 'Example');
  assert.deepEqual(performed(port), ['click_at']);
});

test('a password field is handed to the person, never typed into', async () => {
  const port = createActionPort({ elements: [password] });
  const r = await run(port, createApprovalStore(), { action: 'type', index: 0, text: 'hunter2' }, { elements: [password] });
  assert.equal(r.needsHuman, true);
  assert.equal(performed(port).length, 0);
});

test('typing into an ordinary field proceeds', async () => {
  const port = createActionPort({ elements: [search] });
  await run(port, createApprovalStore(), { action: 'type', index: 0, text: 'hello' }, { elements: [search] });
  assert.deepEqual(performed(port), ['type']);
});

test('an index that was not part of the last inspection is a stale-page conflict', async () => {
  const port = createActionPort({ elements: [link] });
  await assert.rejects(run(port, createApprovalStore(), { action: 'click', index: 7 }, { elements: [link] }), (e) => e.code === 'SESSION_STATE_CONFLICT' && e.status === 409);
});

test('navigate to a private or local address is ACTION_BLOCKED and does not navigate', async () => {
  const port = createActionPort();
  await assert.rejects(run(port, createApprovalStore(), { action: 'navigate', url: 'http://127.0.0.1:8080/admin' }), (e) => e.code === 'ACTION_BLOCKED');
  assert.equal(performed(port).length, 0);
});

test('navigate to a public address proceeds', async () => {
  const port = createActionPort();
  await run(port, createApprovalStore(), { action: 'navigate', url: 'https://example.com/' });
  assert.deepEqual(performed(port), ['navigate']);
});

test('Enter with no known focus is handed to the person (intentional; legacy allowed it)', async () => {
  const port = createActionPort({ focused: null });
  const r = await run(port, createApprovalStore(), { action: 'press_key', key: 'Enter' });
  assert.equal(r.needsHuman, true);
  assert.equal(performed(port).length, 0);
});

test('Enter on a form control is for the person (legacy rule), not an approval; a plain key does not', async () => {
  const store = createApprovalStore();
  const port = createActionPort({ focused: submit });
  const r = await run(port, store, { action: 'press_key', key: 'Enter' });
  assert.equal(r.needsHuman, true);
  assert.equal(r.needsApproval, undefined);
  assert.equal(performed(port).length, 0);
  const port2 = createActionPort({ focused: search });
  await run(port2, store, { action: 'press_key', key: 'Tab' });
  assert.deepEqual(performed(port2), ['press_key']);
});

test('a text click with no matching control is refused as a page-changed conflict (legacy), never a guessed click', async () => {
  const port = createActionPort({ textTarget: null });
  await assert.rejects(run(port, createApprovalStore(), { action: 'click_text', text: 'Read more' }), (e) => e.code === 'SESSION_STATE_CONFLICT');
  assert.equal(performed(port).length, 0);
});

test('inspect and screenshot do not need approval and do not change the page', async () => {
  const port = createActionPort();
  const shot = await run(port, createApprovalStore(), { action: 'screenshot' });
  assert.equal(shot.screenshot.mime, 'image/jpeg');
  assert.equal(shot.screenshot.width, 1280);
  assert.ok(shot.page, 'screenshot also returns the page, as the legacy service did');
  const insp = await run(port, createApprovalStore(), { action: 'inspect' });
  assert.equal(insp.page.title, 'Example');
  assert.deepEqual(performed(port), ['screenshot']);
});
