// H-1B: `type` and `select_option` must act only on the control that was inspected, classified and approved.
// Real-browser tests against local fixture pages. Run only with a Chromium binary:
//   SC_REAL_BROWSER=1 SC_CHROMIUM_PATH=/path/to/chromium node --test h1c-stale-control-real.test.mjs
// Without those variables every test is skipped.
//
// Each fixture puts the control below a 3000px spacer, so acting on it scrolls. The first scroll runs
// `swapScript` after the control was classified and tagged but before the action, which is the window the
// identity checks must cover. Tests record the view the model would see with an `inspect` action first.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const REAL = process.env.SC_REAL_BROWSER === '1' && Boolean(process.env.SC_CHROMIUM_PATH);
const skip = REAL ? false : 'set SC_REAL_BROWSER=1 and SC_CHROMIUM_PATH to run real-browser stale-control tests';

let chromium;
let browser;
let runAction;
let endSession;
let inspectPageDetailed;
let tagInspectedControl;
let guardedPress;
let resolveTaggedOption;
let selectTagged;
let TYPE_EVENTS;
let createApprovalStore;
let counter = 0;

before(async () => {
  if (!REAL) return;
  ({ chromium } = await import('playwright-core'));
  ({ runAction, endSession } = await import('./server.mjs'));
  ({ inspectPageDetailed, tagInspectedControl, guardedPress, resolveTaggedOption, selectTagged, TYPE_EVENTS } = await import('./controls.mjs'));
  ({ createApprovalStore } = await import('./approval-tokens.mjs'));
  browser = await chromium.launch({
    executablePath: process.env.SC_CHROMIUM_PATH,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
});

after(async () => { await browser?.close(); });

/** Page with the control below a spacer. The first scroll runs swapScript, once. */
function page(body, swapScript = '', extra = '') {
  return `<!doctype html><html><body>
<div style="height:3000px"></div>
<div id="container">${body}</div>
${extra}
<script>
  let swapped = false;
  window.addEventListener('scroll', () => {
    if (swapped) return; swapped = true;
    const card = document.getElementById('card');
    const container = document.getElementById('container');
    ${swapScript}
  });
</script>
</body></html>`;
}

async function open(html) {
  const context = await browser.newContext();
  const pg = await context.newPage();
  await pg.setContent(html);
  counter += 1;
  const state = { id: `h1c-session-${counter}`, userId: 'user-a', context };
  // Record the view the model is shown, as the real protocol does, before any index-based action.
  await runAction(state, { action: 'inspect' });
  return { state, page: pg, close: () => context.close() };
}

const attempt = (promise) => promise.then((r) => ({ r }), (e) => ({ e }));

/** Index of the first listed control whose label contains `needle`. Reads the live page, like the model's view. */
async function indexOf(pg, needle) {
  const hit = (await inspectPageDetailed(pg)).targets.find((t) => String(t.label || '').toLowerCase().includes(needle));
  assert.ok(hit, `fixture must list a control labelled "${needle}"`);
  return hit.index;
}

const valueOf = (pg, id) => pg.evaluate((elementId) => {
  const el = document.getElementById(elementId);
  return el ? (el.value ?? el.textContent) : null;
}, id);

// --- Typing: the control changes before the action -----------------------------------------------------

test('a benign field that becomes sensitive after it was shown, before typing, is not typed into', { skip }, async () => {
  const { state, page: pg, close } = await open(page('<input id="card" type="text" aria-label="Search">'));
  try {
    const index = await indexOf(pg, 'search');
    await pg.evaluate(() => document.getElementById('card').setAttribute('aria-label', 'Delete account'));
    const out = await attempt(runAction(state, { action: 'type', index, text: 'hello' }, createApprovalStore()));
    assert.equal(await valueOf(pg, 'card'), '', 'nothing is typed into the changed control');
    assert.ok(out.e, 'the action is refused');
    assert.match(out.e.message, /changed|inspect/i);
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('a sensitive field approved, then replaced before the approved typing, receives no text', { skip }, async () => {
  const { state, page: pg, close } = await open(page('<input id="card" type="text" aria-label="Delete account">'));
  try {
    const approvals = createApprovalStore();
    const index = await indexOf(pg, 'delete account');
    const held = await runAction(state, { action: 'type', index, text: 'hello' }, approvals);
    assert.equal(held.needsApproval, true, 'the sensitive field needs a token');
    await pg.evaluate(() => {
      const benign = document.createElement('input');
      benign.id = 'benign'; benign.type = 'text'; benign.setAttribute('aria-label', 'Search');
      document.getElementById('card').replaceWith(benign);
    });
    const out = await attempt(runAction(state, { action: 'type', index, text: 'hello', approvalToken: held.approvalToken }, approvals));
    assert.equal(await valueOf(pg, 'benign'), '', 'the replacement is not typed into under the approval');
    assert.ok(out.e, 'the approved action is refused when its field was replaced');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

// Identity is checked again at the interaction boundary, after tagging. This runs the real tag and guard
// steps, changes the control in between, and checks the action never runs.
async function boundary(html, mutation, act) {
  const opened = await open(page(html));
  const pg = opened.page;
  const inspected = await inspectPageDetailed(pg);
  const index = inspected.targets.find((t) => String(t.label || '').toLowerCase().includes('search')).index;
  const pressed = await tagInspectedControl(pg, index, inspected.targets[index]);
  await pg.evaluate(mutation);
  let ran = false;
  const out = await attempt(guardedPress(pg, pressed, { events: TYPE_EVENTS, kind: 'type' }, async (locator) => { ran = true; await act(locator); }));
  return { ran, out, pg, done: async () => { await endSession(opened.state.id).catch(() => {}); await opened.close(); } };
}

test('after tagging, a field whose label changes is refused at the boundary; the action does not run', { skip }, async () => {
  const r = await boundary('<input id="card" type="text" aria-label="Search">',
    "document.getElementById('card').setAttribute('aria-label', 'Delete account')",
    (locator) => locator.fill('hello'));
  try {
  const { ran, out, pg } = r;
  assert.equal(ran, false, 'the typing action must not run against a changed control');
  assert.ok(out.e, 'refused');
  assert.equal(await valueOf(pg, 'card'), '');
  } finally { await r.done(); }
});

test('after tagging, a field that becomes a password field is refused at the boundary; nothing is typed', { skip }, async () => {
  const r = await boundary('<input id="card" type="text" aria-label="Search">',
    "document.getElementById('card').setAttribute('type', 'password')",
    (locator) => locator.fill('hello'));
  try {
  const { ran, out, pg } = r;
  assert.equal(ran, false);
  assert.ok(out.e, 'refused');
  assert.equal(await valueOf(pg, 'card'), '');
  } finally { await r.done(); }
});

test('after tagging, a field whose role changes is refused at the boundary', { skip }, async () => {
  const r = await boundary('<input id="card" type="text" aria-label="Search">',
    "document.getElementById('card').setAttribute('role', 'searchbox')",
    (locator) => locator.fill('hello'));
  try {
  const { ran, out, pg } = r;
  assert.equal(ran, false);
  assert.ok(out.e, 'refused');
  assert.equal(await valueOf(pg, 'card'), '');
  } finally { await r.done(); }
});

test('after tagging, a field moved into a form is refused at the boundary', { skip }, async () => {
  const r = await boundary('<input id="card" type="text" aria-label="Search">',
    "const f = document.createElement('form'); document.getElementById('container').insertBefore(f, document.getElementById('card')); f.appendChild(document.getElementById('card'))",
    (locator) => locator.fill('hello'));
  try {
  const { ran, out, pg } = r;
  assert.equal(ran, false);
  assert.ok(out.e, 'refused');
  assert.equal(await valueOf(pg, 'card'), '');
  } finally { await r.done(); }
});

test('a field whose label changes during the typing events, after the pre-action check, is refused by the guard', { skip }, async () => {
  // The change happens on focus, which is after the install check and before the first input event.
  const { state, page: pg, close } = await open(page(
    '<input id="card" type="text" aria-label="Search" onfocus="this.setAttribute(\'aria-label\', \'Delete account\')">',
  ));
  try {
    const index = await indexOf(pg, 'search');
    const out = await attempt(runAction(state, { action: 'type', index, text: 'hello' }, createApprovalStore()));
    assert.equal(await valueOf(pg, 'card'), '', 'no character lands in a field that changed during typing');
    assert.ok(out.e, 'the action is refused');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

// --- Stale index ------------------------------------------------------------------------------------------

test('a stale index that now points to a different control is refused; neither control is typed into', { skip }, async () => {
  const { state, page: pg, close } = await open(page('<input id="card" type="text" aria-label="Delete account">'));
  try {
    const approvals = createApprovalStore();
    const index = await indexOf(pg, 'delete account');
    const held = await runAction(state, { action: 'type', index, text: 'hello' }, approvals);
    assert.equal(held.needsApproval, true);
    // The page gains a control before the sensitive one. Nothing re-inspects, so the index is now stale.
    await pg.evaluate(() => {
      const b = document.createElement('input');
      b.id = 'benign'; b.type = 'text'; b.setAttribute('aria-label', 'Search');
      document.getElementById('container').insertBefore(b, document.getElementById('card'));
    });
    const now = (await inspectPageDetailed(pg)).targets[index];
    assert.notEqual(now.label, 'Delete account', 'premise: the stale index now names another control');
    const approved = await attempt(runAction(state, { action: 'type', index, text: 'hello', approvalToken: held.approvalToken }, approvals));
    const plain = await attempt(runAction(state, { action: 'type', index, text: 'hello' }, approvals));
    assert.equal(await valueOf(pg, 'benign'), '', 'the other control is not typed into');
    assert.equal(await valueOf(pg, 'card'), '', 'the approved control is not typed into either');
    assert.ok(approved.e, 'the approved action is refused for the stale index');
    assert.ok(plain.e, 'the unapproved action is refused for the stale index');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

// --- Dropdowns --------------------------------------------------------------------------------------------

const PLAN = '<select id="card" aria-label="Plan"><option value="basic">Basic</option><option value="del">Delete account</option></select>';

test('an approved option whose value changed after approval is not selected; approval is asked again', { skip }, async () => {
  const { state, page: pg, close } = await open(page(PLAN));
  try {
    const approvals = createApprovalStore();
    const index = await indexOf(pg, 'plan');
    const held = await runAction(state, { action: 'select_option', index, option: 'Delete account' }, approvals);
    assert.equal(held.needsApproval, true);
    await pg.evaluate(() => { document.getElementById('card').options[1].value = 'changed'; });
    const again = await runAction(state, { action: 'select_option', index, option: 'Delete account', approvalToken: held.approvalToken }, approvals);
    assert.equal(again.needsApproval, true, 'the option changed, so the old approval does not cover it');
    assert.equal(await valueOf(pg, 'card'), 'basic', 'nothing is selected');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('an option added to the dropdown after approval asks for approval again, even though the approved option is unchanged', { skip }, async () => {
  const { state, page: pg, close } = await open(page(PLAN));
  try {
    const approvals = createApprovalStore();
    const index = await indexOf(pg, 'plan');
    const held = await runAction(state, { action: 'select_option', index, option: 'Delete account' }, approvals);
    assert.equal(held.needsApproval, true);
    await pg.evaluate(() => { document.getElementById('card').add(new Option('Pro', 'pro')); });
    const again = await runAction(state, { action: 'select_option', index, option: 'Delete account', approvalToken: held.approvalToken }, approvals);
    assert.equal(again.needsApproval, true, 'the option list changed, so the old approval does not cover it');
    assert.equal(await valueOf(pg, 'card'), 'basic', 'nothing is selected');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('a dropdown replaced after approval, before the approved selection, receives no selection', { skip }, async () => {
  const { state, page: pg, close } = await open(page(PLAN));
  try {
    const approvals = createApprovalStore();
    const index = await indexOf(pg, 'plan');
    const held = await runAction(state, { action: 'select_option', index, option: 'Delete account' }, approvals);
    assert.equal(held.needsApproval, true);
    // A different dropdown takes its place. It has the same label, but no longer offers the approved option.
    await pg.evaluate(() => {
      const benign = document.createElement('select');
      benign.id = 'benign';
      benign.setAttribute('aria-label', 'Plan');
      benign.innerHTML = '<option value="basic">Basic</option><option value="pro">Pro</option>';
      document.getElementById('card').replaceWith(benign);
    });
    const out = await attempt(runAction(state, { action: 'select_option', index, option: 'Delete account', approvalToken: held.approvalToken }, approvals));
    assert.equal(await pg.evaluate(() => document.getElementById('benign').selectedIndex), 0, 'the replacement is not selected');
    assert.ok(out.e, 'the approved selection is refused');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

// Boundary: the approved option is re-checked against the page at the moment of selection.
async function selectBoundary(mutation) {
  const opened = await open(page(PLAN));
  const pg = opened.page;
  const inspected = await inspectPageDetailed(pg);
  const index = inspected.targets.find((t) => String(t.label || '').toLowerCase().includes('plan')).index;
  const pressed = await tagInspectedControl(pg, index, inspected.targets[index]);
  const resolved = await resolveTaggedOption(pg, pressed, 'Delete account');
  assert.ok(resolved, 'the option resolves before the change');
  await pg.evaluate(mutation);
  const out = await attempt(selectTagged(pg, pressed, { option: 'Delete account', ...resolved }));
  return { out, pg, done: async () => { await endSession(opened.state.id).catch(() => {}); await opened.close(); } };
}

test('an option whose value changes between resolution and selection is refused; nothing is selected', { skip }, async () => {
  const r = await selectBoundary(() => { document.getElementById('card').options[1].value = 'changed'; });
  try {
    assert.ok(r.out.e, 'the selection is refused');
    assert.equal(await valueOf(r.pg, 'card'), 'basic');
  } finally { await r.done(); }
});

test('an option added to the list between resolution and selection is refused; nothing is selected', { skip }, async () => {
  const r = await selectBoundary(() => { document.getElementById('card').add(new Option('Pro', 'pro')); });
  try {
    assert.ok(r.out.e, 'the selection is refused');
    assert.equal(await valueOf(r.pg, 'card'), 'basic');
  } finally { await r.done(); }
});

test('a dropdown whose label changes between resolution and selection is refused; nothing is selected', { skip }, async () => {
  const r = await selectBoundary(() => { document.getElementById('card').setAttribute('aria-label', 'Delete plan'); });
  try {
    assert.ok(r.out.e, 'the selection is refused');
    assert.equal(await valueOf(r.pg, 'card'), 'basic');
  } finally { await r.done(); }
});

test('a dropdown replaced between resolution and selection is refused; nothing is selected', { skip }, async () => {
  const r = await selectBoundary(() => {
    const benign = document.createElement('select');
    benign.id = 'benign';
    benign.setAttribute('aria-label', 'Plan');
    benign.innerHTML = '<option value="basic">Basic</option><option value="del">Delete account</option>';
    document.getElementById('card').replaceWith(benign);
  });
  try {
    assert.ok(r.out.e, 'the selection is refused');
    assert.equal(await r.pg.evaluate(() => document.getElementById('benign').selectedIndex), 0);
  } finally { await r.done(); }
});

// --- Legitimate workflows still work ----------------------------------------------------------------------

test('legitimate typing into an ordinary field works and fires input', { skip }, async () => {
  const { state, page: pg, close } = await open(page('<input id="card" type="text" aria-label="Search">'));
  try {
    const index = await indexOf(pg, 'search');
    const result = await runAction(state, { action: 'type', index, text: 'hello world' }, createApprovalStore());
    assert.equal(result.needsApproval, undefined);
    assert.equal(await valueOf(pg, 'card'), 'hello world');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('legitimate selection of a benign option works, and an approved sensitive option is selected once', { skip }, async () => {
  const benign = await open(page('<select id="card" aria-label="Plan"><option value="basic">Basic</option><option value="pro">Pro</option></select>'));
  try {
    const index = await indexOf(benign.page, 'plan');
    await runAction(benign.state, { action: 'select_option', index, option: 'Pro' }, createApprovalStore());
    assert.equal(await valueOf(benign.page, 'card'), 'pro');
  } finally { await endSession(benign.state.id).catch(() => {}); await benign.close(); }

  const approved = await open(page(PLAN));
  try {
    const approvals = createApprovalStore();
    const index = await indexOf(approved.page, 'plan');
    const held = await runAction(approved.state, { action: 'select_option', index, option: 'Delete account' }, approvals);
    assert.equal(held.needsApproval, true);
    await runAction(approved.state, { action: 'select_option', index, option: 'Delete account', approvalToken: held.approvalToken }, approvals);
    assert.equal(await valueOf(approved.page, 'card'), 'del');
  } finally { await endSession(approved.state.id).catch(() => {}); await approved.close(); }
});

// --- Focused editors ---------------------------------------------------------------------------------------

// The editor is focused by clicking the listed card. The editor itself is too faint to be listed, so typing
// goes through the focused-editor path, which is the path that types into whatever has focus.
const EDITOR = `<div id="card" style="cursor:pointer;width:300px;height:30px" onclick="document.getElementById('ed').focus()">Edit note</div>
<div id="ed" contenteditable="true" aria-label="Notes" style="opacity:0.01;position:absolute;width:300px;height:30px"></div>`;

test('legitimate typing into a focused editor works after the user clicked into it', { skip }, async () => {
  const { state, page: pg, close } = await open(page(EDITOR));
  try {
    const approvals = createApprovalStore();
    const index = await indexOf(pg, 'edit note');
    await runAction(state, { action: 'click', index }, approvals);
    const result = await runAction(state, { action: 'type', index, text: 'hi there' }, approvals);
    assert.equal(result.needsApproval, undefined);
    assert.equal(await valueOf(pg, 'ed'), 'hi there');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('a focused editor whose label changes while text is being typed receives no further text', { skip }, async () => {
  const html = EDITOR.replace('aria-label="Notes"', 'aria-label="Notes" onkeydown="this.setAttribute(\'aria-label\', \'Delete account\')"');
  const { state, page: pg, close } = await open(page(html));
  try {
    const approvals = createApprovalStore();
    const index = await indexOf(pg, 'edit note');
    await runAction(state, { action: 'click', index }, approvals);
    const out = await attempt(runAction(state, { action: 'type', index, text: 'hello' }, approvals));
    assert.equal(await valueOf(pg, 'ed'), '', 'no character lands once the editor changed');
    assert.ok(out.e, 'the action is refused');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

// --- Shadow roots -----------------------------------------------------------------------------------------

const SHADOW = `<div id="host"></div>
<script>
  const root = document.getElementById('host').attachShadow({ mode: 'open' });
  root.innerHTML = '<input id="sh" type="text" aria-label="Notes">';
</script>`;

test('a control inside an open shadow root is typed into, and refused when its label changes before typing', { skip }, async () => {
  const ok = await open(page(SHADOW));
  try {
    const index = await indexOf(ok.page, 'notes');
    await runAction(ok.state, { action: 'type', index, text: 'in shadow' }, createApprovalStore());
    const value = await ok.page.evaluate(() => document.getElementById('host').shadowRoot.getElementById('sh').value);
    assert.equal(value, 'in shadow');
  } finally { await endSession(ok.state.id).catch(() => {}); await ok.close(); }

  const swapped = await open(page(SHADOW));
  try {
    const index = await indexOf(swapped.page, 'notes');
    // The label changes after the model was shown the control, before the action.
    await swapped.page.evaluate(() => document.getElementById('host').shadowRoot.getElementById('sh').setAttribute('aria-label', 'Delete account'));
    const out = await attempt(runAction(swapped.state, { action: 'type', index, text: 'hello' }, createApprovalStore()));
    const value = await swapped.page.evaluate(() => document.getElementById('host').shadowRoot.getElementById('sh').value);
    assert.equal(value, '', 'nothing is typed into the shadow control after it changed');
    assert.ok(out.e, 'the action is refused');
  } finally { await endSession(swapped.state.id).catch(() => {}); await swapped.close(); }
});
