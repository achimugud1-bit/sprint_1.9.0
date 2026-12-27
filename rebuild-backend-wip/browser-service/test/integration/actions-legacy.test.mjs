// Restored legacy rules, and the new DNS-aware navigation checks. Each expected value here comes from the
// legacy controls module (clampScroll, clampWait, ALLOWED_KEYS, checkKeyPress, gateFor, indexIsLastClick,
// goBackSafely) or from the security requirements, not from the implementation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAction, parseAction, SETTLE } from '../../src/browser/actions.mjs';
import { createApprovalStore } from '../../src/policy/approval-tokens.mjs';
import { createActionPort } from '../helpers/fakes.mjs';

const ID = { userId: 'user-a' };
const SESSION = 'sess-1';
const PUBLIC = async () => [{ address: '93.184.216.34', family: 4 }];
const PRIVATE = async () => [{ address: '10.0.0.7', family: 4 }];
const NOT_FOUND = async () => { throw new Error('ENOTFOUND'); };
const noSettle = async () => {};
const text = { tag: 'input', type: 'text', label: 'Search', formId: true, disabled: false };
const card = { tag: 'input', type: 'text', label: 'Card number', formId: true, disabled: false };
const button = { tag: 'button', type: 'button', label: 'Menu', formId: false, disabled: false };
const checkbox = { tag: 'input', type: 'checkbox', label: 'Agree', formId: true, disabled: false };
const select = { tag: 'select', type: '', label: 'Plan', formId: true, disabled: false, options: ['Basic', 'Pro'] };

function run(port, body, { elements = [], store = createApprovalStore(), resolve = PUBLIC, settle = noSettle, handle } = {}) {
  return runAction({ port, store, identity: ID, sessionId: SESSION, handle: handle ?? { elements }, body, resolve, settle });
}
const performed = (port) => port.ops.filter(([op]) => !['elementAt', 'findText', 'focusedTarget', 'activeControl', 'lastClick', 'focusMatchesLastClick'].includes(op));

// ---- scroll and wait: clamped, not rejected (legacy clampScroll / clampWait)
test('scroll amount is clamped to 100..3000 and defaults to 600', () => {
  assert.equal(parseAction({ action: 'scroll', direction: 'down', amount: 99999 }).amount, 3000);
  assert.equal(parseAction({ action: 'scroll', direction: 'down', amount: 5 }).amount, 100);
  assert.equal(parseAction({ action: 'scroll', direction: 'down' }).amount, 600);
  assert.equal(parseAction({ action: 'scroll', direction: 'down', amount: 'lots' }).amount, 600);
});

test('wait is clamped to 500..3000 ms and defaults to 1000', () => {
  assert.equal(parseAction({ action: 'wait', ms: 99999 }).ms, 3000);
  assert.equal(parseAction({ action: 'wait', ms: 1 }).ms, 500);
  assert.equal(parseAction({ action: 'wait' }).ms, 1000);
  assert.throws(() => parseAction({ action: 'wait', ms: 'soon' }), (e) => e.code === 'INVALID_REQUEST');
});

// ---- press_key allowlist and the legacy Enter rules
test('press_key only accepts the legacy allowlist; other keys are refused before any browser call', async () => {
  for (const key of ['a', 'Delete', 'Backspace', 'Control+a', 'Meta+q', 'Space']) {
    const port = createActionPort();
    await assert.rejects(run(port, { action: 'press_key', key }), (e) => e.code === 'INVALID_REQUEST', key);
    assert.equal(performed(port).length, 0);
  }
  const port = createActionPort({ focused: text });
  await run(port, { action: 'press_key', key: 'ArrowDown' });
  assert.deepEqual(performed(port), [['press_key', { key: 'ArrowDown' }]]);
});

test('Enter on a button or link is for the person', async () => {
  const port = createActionPort({ focused: { ...button, role: 'button' } });
  const r = await run(port, { action: 'press_key', key: 'Enter' });
  assert.equal(r.needsHuman, true);
  assert.equal(performed(port).length, 0);
});

test('Enter on a sensitive field is for the person', async () => {
  const port = createActionPort({ focused: { tag: 'input', type: 'password', label: '', formId: false, disabled: false } });
  assert.equal((await run(port, { action: 'press_key', key: 'Enter' })).needsHuman, true);
});

// ---- click_at: viewport bounds and integers, before any browser call
test('click_at outside the viewport is refused, and nothing is looked up or clicked', async () => {
  for (const [x, y] of [[-1, 10], [10, -1], [1280, 10], [10, 800]]) {
    const port = createActionPort();
    await assert.rejects(run(port, { action: 'click_at', x, y }), (e) => e.code === 'INVALID_REQUEST', `${x},${y}`);
    assert.equal(port.ops.length, 0);
  }
});

test('click_at uses the page viewport for its bounds', async () => {
  const port = createActionPort({ viewportSize: { width: 800, height: 600 } });
  await assert.rejects(run(port, { action: 'click_at', x: 900, y: 10 }), (e) => e.code === 'INVALID_REQUEST');
});

test('click_at with fractional coordinates is refused', async () => {
  await assert.rejects(run(createActionPort(), { action: 'click_at', x: 1.5, y: 2 }), (e) => e.code === 'INVALID_REQUEST');
});

// ---- select_option: the option text is classified (legacy gateFor(target, option))
test('select_option with a sensitive option needs approval; a plain option proceeds', async () => {
  const store = createApprovalStore();
  const port = createActionPort({ elements: [{ ...select, label: 'Plan' }] });
  const needs = await run(port, { action: 'select_option', index: 0, option: 'Delete my account' }, { elements: [select], store });
  assert.equal(needs.needsApproval, true);
  assert.equal(performed(port).length, 0);
  const ok = await run(createActionPort(), { action: 'select_option', index: 0, option: 'Pro' }, { elements: [select], store });
  assert.equal(ok.needsApproval, undefined);
});

test('select_option on something that is not a dropdown is refused', async () => {
  await assert.rejects(run(createActionPort(), { action: 'select_option', index: 0, option: 'Pro' }, { elements: [text] }), (e) => e.code === 'INVALID_REQUEST');
});

test('an approval for one option cannot be replayed for another', async () => {
  const store = createApprovalStore();
  const first = await run(createActionPort(), { action: 'select_option', index: 0, option: 'Delete account' }, { elements: [select], store });
  const replay = await run(createActionPort(), { action: 'select_option', index: 0, option: 'Remove everything', approvalToken: first.approvalToken }, { elements: [select], store });
  assert.equal(replay.needsApproval, true, 'a different option must not consume the token');
});

// ---- type: field-type rules and the visual-editor focus fallback (legacy typeIntoControl / indexIsLastClick)
test('type into a checkbox or button is not typed into; it is handed to the person', async () => {
  for (const el of [checkbox, button]) {
    const port = createActionPort({ elements: [el] });
    const r = await run(port, { action: 'type', index: 0, text: 'x' }, { elements: [el] });
    assert.equal(r.needsHuman, true, el.type || el.tag);
    assert.equal(performed(port).length, 0);
  }
});

test('type into a focused editor is allowed only when it is the box the last click focused', async () => {
  const editor = { tag: 'div', type: '', label: 'Heading', formId: false, disabled: false, editable: false };
  const focusedEditor = { tag: 'div', type: '', label: 'Heading text', editable: true };
  const port = createActionPort({ elements: [editor], focusedEditable: focusedEditor, lastClickState: { index: 0, label: 'Heading' }, focusMatches: true });
  await run(port, { action: 'type', index: 0, text: 'Hello' }, { elements: [editor] });
  assert.deepEqual(performed(port), [['type_focused', { text: 'Hello' }]]);
});

test('the focus fallback refuses a focus that was not the last click', async () => {
  const editor = { tag: 'div', type: '', label: 'Heading', formId: false, disabled: false, editable: false };
  const port = createActionPort({ elements: [editor], focusedEditable: { tag: 'div', editable: true, type: '' }, lastClickState: null, focusMatches: false });
  const r = await run(port, { action: 'type', index: 0, text: 'Hello' }, { elements: [editor] });
  assert.equal(r.needsHuman, true);
  assert.equal(performed(port).length, 0);
});

test('focus fallback text must be a single line', async () => {
  const editor = { tag: 'div', type: '', label: 'Heading', formId: false, disabled: false, editable: false };
  const port = createActionPort({ elements: [editor], focusedEditable: { tag: 'div', editable: true, type: '' }, lastClickState: { index: 0, label: 'Heading' }, focusMatches: true });
  await assert.rejects(run(port, { action: 'type', index: 0, text: 'line one\nline two' }, { elements: [editor] }), (e) => e.code === 'INVALID_REQUEST');
  assert.equal(performed(port).length, 0);
});

test('an approval for one typed value cannot be replayed with a different value', async () => {
  const store = createApprovalStore();
  const first = await run(createActionPort({ elements: [card] }), { action: 'type', index: 0, text: '4111' }, { elements: [card], store });
  assert.equal(first.needsApproval, true);
  const port = createActionPort({ elements: [card] });
  const replay = await run(port, { action: 'type', index: 0, text: '9999', approvalToken: first.approvalToken }, { elements: [card], store });
  assert.equal(replay.needsApproval, true, 'the token is bound to the exact value');
  assert.equal(performed(port).length, 0);
});

// ---- navigate and links: DNS-aware
test('navigate to a name that resolves to a private address is ACTION_BLOCKED and does not navigate', async () => {
  const port = createActionPort();
  await assert.rejects(run(port, { action: 'navigate', url: 'https://intranet.example/' }, { resolve: PRIVATE }), (e) => e.code === 'ACTION_BLOCKED');
  assert.equal(performed(port).length, 0);
  assert.ok(!(await run(createActionPort(), { action: 'inspect' }, { resolve: PRIVATE }).catch((e) => e)).message?.includes('10.0.0.7'));
});

test('navigate to a name that resolves to a public address proceeds', async () => {
  const port = createActionPort();
  await run(port, { action: 'navigate', url: 'https://example.com/' }, { resolve: PUBLIC });
  assert.deepEqual(performed(port), [['navigate', { url: 'https://example.com/' }]]);
});

test('navigate to a name that does not resolve is INVALID_REQUEST, with no navigation', async () => {
  const port = createActionPort();
  await assert.rejects(run(port, { action: 'navigate', url: 'https://no-such-host.example/' }, { resolve: NOT_FOUND }), (e) => e.code === 'INVALID_REQUEST');
  assert.equal(performed(port).length, 0);
});

test('a link whose host resolves to a private address is refused before the click', async () => {
  const link = { tag: 'a', type: '', label: 'Docs', href: 'https://docs.example/x', formId: false, disabled: false };
  const port = createActionPort({ elements: [link] });
  await assert.rejects(run(port, { action: 'click', index: 0 }, { elements: [link], resolve: PRIVATE }), (e) => e.code === 'ACTION_BLOCKED');
  assert.equal(performed(port).length, 0);
});

// ---- go_back: the arriving page is checked, like the legacy goBackSafely
test('going back to a disallowed address clears the page and reports ACTION_BLOCKED', async () => {
  const port = createActionPort({ currentUrl: 'http://127.0.0.1:9000/admin' });
  await assert.rejects(run(port, { action: 'go_back' }), (e) => e.code === 'ACTION_BLOCKED');
  assert.deepEqual(performed(port).map(([op]) => op), ['go_back', 'navigate_blank']);
});

test('going back with no earlier page is INVALID_REQUEST', async () => {
  const port = createActionPort({ goBackMoved: false });
  await assert.rejects(run(port, { action: 'go_back' }), (e) => e.code === 'INVALID_REQUEST');
});

// ---- browser failures: stable, non-retried, no page detail
test('a browser failure is SESSION_STATE_CONFLICT with no raw detail, and is not retried', async () => {
  const port = createActionPort({ elements: [{ tag: 'a', href: '', label: 'Go', formId: false, disabled: false }], performFails: true });
  const err = await run(port, { action: 'click', index: 0 }, { elements: [{ tag: 'a', href: '', label: 'Go', formId: false, disabled: false }] }).catch((e) => e);
  assert.equal(err.code, 'SESSION_STATE_CONFLICT');
  assert.equal(err.status, 409);
  assert.equal(err.retryable, false);
  assert.ok(!err.message.includes('selector'), 'raw browser detail is not returned');
  assert.equal(port.ops.filter(([op]) => op === 'click').length, 1, 'the write was attempted once');
});

// ---- settle times and the screenshot shape
test('actions wait the legacy settle time before reading the page', async () => {
  const waits = [];
  const go = { tag: 'a', href: '', label: 'Go', formId: false, disabled: false, index: 0 };
  const port = createActionPort({ elements: [go], textTarget: go });
  await run(port, { action: 'click_text', text: 'Go' }, { elements: [go], settle: async (ms) => { waits.push(ms); } });
  assert.deepEqual(waits, [SETTLE.click_text]);
});

test('screenshot returns the image and the page', async () => {
  const r = await run(createActionPort(), { action: 'screenshot' });
  assert.equal(r.screenshot.mime, 'image/jpeg');
  assert.ok(r.page && typeof r.page.url === 'string');
});
