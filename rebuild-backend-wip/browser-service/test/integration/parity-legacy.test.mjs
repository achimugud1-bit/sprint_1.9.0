// Legacy parity cases that the broader action tests do not pin down. Each case names the legacy behaviour it
// corresponds to (controls.mjs / policy.mjs / server.mjs) and the expected rebuild outcome. Where the rebuild
// deliberately differs, the test says so: the difference is intended and is listed in the README parity table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAction } from '../../src/browser/actions.mjs';
import { createApprovalStore } from '../../src/policy/approval-tokens.mjs';
import { createActionPort } from '../helpers/fakes.mjs';

const ID = { userId: 'user-a' };
const PUBLIC = async () => [{ address: '93.184.216.34', family: 4 }];
const noSettle = async () => {};
const performed = (port) => port.ops.filter(([op]) => !['elementAt', 'findText', 'focusedTarget', 'activeControl', 'lastClick', 'focusMatchesLastClick', 'inspect', 'fileInputCount'].includes(op));

function run(port, body, { elements = [], store = createApprovalStore() } = {}) {
  return runAction({ port, store, identity: ID, sessionId: 's', handle: { elements }, body, resolve: PUBLIC, settle: noSettle });
}

const card = { tag: 'div', type: '', label: 'Product card', formId: false, disabled: false, href: '' };

// ---- disabled controls: legacy refused with "That browser control is unavailable"; rebuild blocks the action.
test('LEGACY click on a disabled control: refused, no click (rebuild: ACTION_BLOCKED)', async () => {
  const disabled = { tag: 'button', type: '', label: 'Continue', formId: false, disabled: true, href: '' };
  const port = createActionPort({ elements: [disabled] });
  await assert.rejects(run(port, { action: 'click', index: 0 }, { elements: [disabled] }), (e) => e.code === 'ACTION_BLOCKED');
  assert.equal(performed(port).length, 0);
});

test('LEGACY click_text on a disabled match: refused, no click (rebuild: ACTION_BLOCKED)', async () => {
  const disabled = { tag: 'button', type: '', label: 'Continue', formId: false, disabled: true, href: '', index: 0 };
  const port = createActionPort({ elements: [disabled], textTarget: disabled });
  await assert.rejects(run(port, { action: 'click_text', text: 'Continue' }, { elements: [disabled] }), (e) => e.code === 'ACTION_BLOCKED');
  assert.equal(performed(port).length, 0);
});

test('LEGACY select_option on a disabled dropdown: refused, no selection (rebuild: ACTION_BLOCKED)', async () => {
  const select = { tag: 'select', type: '', label: 'Plan', formId: true, disabled: true, options: ['Basic'] };
  const port = createActionPort({ elements: [select] });
  await assert.rejects(run(port, { action: 'select_option', index: 0, option: 'Basic' }, { elements: [select] }), (e) => e.code === 'ACTION_BLOCKED');
  assert.equal(performed(port).length, 0);
});

// ---- click_at: mouse button mapping (legacy clickButtonFor / page.mouse.click)
test('LEGACY click_at right and double buttons are passed to the page; left is the default', async () => {
  for (const [button, expected] of [['right', 'right'], ['double', 'double'], [undefined, 'left']]) {
    const port = createActionPort({ at: card });
    await run(port, { action: 'click_at', x: 10, y: 10, ...(button ? { button } : {}) }, { elements: [] });
    const op = performed(port).find(([name]) => name === 'click_at');
    assert.ok(op, `click_at performed for ${button ?? 'default'}`);
    assert.equal(op[1].button, expected);
  }
});

test('LEGACY click_at with an unknown button word is refused before any browser call (contract enum)', async () => {
  const port = createActionPort({ at: card });
  await assert.rejects(run(port, { action: 'click_at', x: 10, y: 10, button: 'middle' }), (e) => e.code === 'INVALID_REQUEST');
  assert.equal(port.ops.length, 0);
});

test('INTENTIONAL: click_at button null is refused (contract type is left|right|double, not null)', async () => {
  const port = createActionPort({ at: card });
  await assert.rejects(run(port, { action: 'click_at', x: 10, y: 10, button: null }), (e) => e.code === 'INVALID_REQUEST');
  assert.equal(port.ops.length, 0);
});

// ---- type into an overlay editor whose inspect index has disappeared (legacy: index not on page counts as last click)
test('LEGACY type with a missing index: the focused box is used only when it matches the last click', async () => {
  const focusedEditable = { tag: 'div', type: '', label: 'Title', editable: true };
  const port = createActionPort({ elements: [], focusedEditable, lastClickState: { index: 7, label: 'Title' }, focusMatches: true });
  await run(port, { action: 'type', index: 3, text: 'Hello' }, { elements: [] });
  assert.deepEqual(performed(port), [['type_focused', { text: 'Hello' }]]);
});

test('LEGACY type with a missing index and no recorded click: handed to the person', async () => {
  const port = createActionPort({ elements: [], focusedEditable: { tag: 'div', type: '', label: 'Title', editable: true }, lastClickState: null, focusMatches: true });
  const r = await run(port, { action: 'type', index: 3, text: 'Hello' }, { elements: [] });
  assert.equal(r.needsHuman, true);
  assert.equal(performed(port).length, 0);
});

test('LEGACY type with a missing index and a focus that is not the last click: handed to the person', async () => {
  const port = createActionPort({ elements: [], focusedEditable: { tag: 'div', type: '', label: 'Title', editable: true }, lastClickState: { index: 7, label: 'Title' }, focusMatches: false });
  const r = await run(port, { action: 'type', index: 3, text: 'Hello' }, { elements: [] });
  assert.equal(r.needsHuman, true);
  assert.equal(performed(port).length, 0);
});

// ---- press_key Enter: legacy allowed Enter when nothing was focused (activeControl null)
test('INTENTIONAL: Enter with no known focus is handed to the person (legacy allowed it)', async () => {
  // Reason: focus can sit inside a cross-origin frame that the page cannot report; Enter there could submit.
  const port = createActionPort({ focused: null });
  const r = await run(port, { action: 'press_key', key: 'Enter' });
  assert.equal(r.needsHuman, true);
  assert.equal(performed(port).length, 0);
});

test('LEGACY other allowed keys proceed with no focus check', async () => {
  for (const key of ['Escape', 'Tab', 'ArrowDown', 'PageDown', 'Home']) {
    const port = createActionPort({ focused: null });
    await run(port, { action: 'press_key', key });
    assert.deepEqual(performed(port), [['press_key', { key }]], key);
  }
});

// ---- navigation: scheme, credentials, length (legacy browserUrl)
test('LEGACY navigate to a non-web scheme is refused (javascript:, file:, data:)', async () => {
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi', 'ftp://example.com/']) {
    const port = createActionPort();
    await assert.rejects(run(port, { action: 'navigate', url }), (e) => e.code === 'ACTION_BLOCKED', url);
    assert.equal(performed(port).length, 0, url);
  }
});

test('LEGACY navigate with credentials in the address is refused', async () => {
  const port = createActionPort();
  await assert.rejects(run(port, { action: 'navigate', url: 'https://user:pw@example.com/' }), (e) => e.code === 'ACTION_BLOCKED');
  assert.equal(performed(port).length, 0);
});

test('LEGACY navigate with an address over 2048 characters is INVALID_REQUEST', async () => {
  const port = createActionPort();
  await assert.rejects(run(port, { action: 'navigate', url: `https://example.com/${'a'.repeat(2100)}` }), (e) => e.code === 'INVALID_REQUEST');
  assert.equal(performed(port).length, 0);
});

test('LEGACY navigate with a non-URL is INVALID_REQUEST ("Enter a complete web address")', async () => {
  await assert.rejects(run(createActionPort(), { action: 'navigate', url: 'not a url' }), (e) => e.code === 'INVALID_REQUEST');
});

// ---- length limits (legacy MAX_TEXT_CHARS 4000, click_text 200, option 200)
test('LEGACY type text over 4000 characters is INVALID_REQUEST before any browser call', async () => {
  const port = createActionPort({ elements: [{ tag: 'input', type: 'text', label: 'Search', formId: true, disabled: false }] });
  await assert.rejects(run(port, { action: 'type', index: 0, text: 'x'.repeat(4001) }, { elements: [{ tag: 'input', type: 'text', label: 'Search', formId: true, disabled: false }] }), (e) => e.code === 'INVALID_REQUEST');
  assert.equal(port.ops.length, 0);
});

test('LEGACY click_text over 200 characters is INVALID_REQUEST', async () => {
  await assert.rejects(run(createActionPort(), { action: 'click_text', text: 'x'.repeat(201) }), (e) => e.code === 'INVALID_REQUEST');
});

test('LEGACY select_option over 200 characters is INVALID_REQUEST', async () => {
  const select = { tag: 'select', type: '', label: 'Plan', formId: true, disabled: false, options: [] };
  await assert.rejects(run(createActionPort({ elements: [select] }), { action: 'select_option', index: 0, option: 'x'.repeat(201) }, { elements: [select] }), (e) => e.code === 'INVALID_REQUEST');
});

test('an approval token longer than 128 characters is INVALID_REQUEST (contract bound)', async () => {
  await assert.rejects(run(createActionPort(), { action: 'inspect', approvalToken: 'a'.repeat(129) }), (e) => e.code === 'INVALID_REQUEST');
});

// ---- go_back success (legacy goBackSafely returns and re-inspects)
test('LEGACY go_back to an allowed page: performed, then the page is inspected', async () => {
  const port = createActionPort({ currentUrl: 'https://example.com/earlier' });
  const r = await run(port, { action: 'go_back' });
  assert.deepEqual(performed(port).map(([op]) => op), ['go_back']);
  assert.ok(r.page, 'the refreshed page is returned');
});

// ---- wait: contract types ms as a number; legacy coerced with Number(), so "2000" was accepted. Rebuild refuses it.
test('INTENTIONAL: wait with a numeric string is INVALID_REQUEST (contract ms is a number)', async () => {
  await assert.rejects(run(createActionPort(), { action: 'wait', ms: '2000' }), (e) => e.code === 'INVALID_REQUEST');
});

// ---- legacy classification words that must keep routing to the person / approval
test('LEGACY sensitive words in a control label need approval; a neutral label does not', async () => {
  const pay = { tag: 'a', type: '', label: 'Pay now', formId: false, disabled: false, href: '' };
  const port = createActionPort({ elements: [pay] });
  const r = await run(port, { action: 'click', index: 0 }, { elements: [pay] });
  assert.equal(r.needsApproval, true);
  assert.equal(performed(port).length, 0);
  const neutral = { tag: 'a', type: '', label: 'Read more', formId: false, disabled: false, href: '' };
  const port2 = createActionPort({ elements: [neutral] });
  await run(port2, { action: 'click', index: 0 }, { elements: [neutral] });
  assert.equal(performed(port2).length, 1);
});

test('INTENTIONAL: click_at button empty string is refused (contract enum, no default word)', async () => {
  const port = createActionPort({ at: { tag: 'div', type: '', label: 'Card', formId: false, disabled: false, href: '' } });
  await assert.rejects(run(port, { action: 'click_at', x: 10, y: 10, button: '' }), (e) => e.code === 'INVALID_REQUEST');
  assert.equal(port.ops.length, 0);
});

test('LEGACY Enter on a focused plain element (no form, not a button or link, not sensitive) proceeds', async () => {
  const plain = { tag: 'div', type: '', role: '', label: 'Heading', formId: false, disabled: false, editable: false };
  const port = createActionPort({ focused: plain });
  await run(port, { action: 'press_key', key: 'Enter' });
  assert.deepEqual(performed(port), [['press_key', { key: 'Enter' }]]);
});
