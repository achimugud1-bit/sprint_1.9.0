// H-1 follow-up: a control from the inspect list must be pressed only if it is still the control that was
// classified and approved. Real-browser tests against local fixture pages.
// Run only with a Chromium binary:
//   SC_REAL_BROWSER=1 SC_CHROMIUM_PATH=/path/to/chromium node --test h1b-click-identity-real.test.mjs
// Without those variables every test is skipped.
//
// The fixture puts the control below a 3000px spacer, so pressing it scrolls. The first scroll runs
// `swapScript` after the control was classified and tagged but before the press, which is the window the
// fix must cover. Clicks are counted by element id on a document listener.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const REAL = process.env.SC_REAL_BROWSER === '1' && Boolean(process.env.SC_CHROMIUM_PATH);
const skip = REAL ? false : 'set SC_REAL_BROWSER=1 and SC_CHROMIUM_PATH to run real-browser identity tests';

let chromium;
let browser;
let runAction;
let endSession;
let inspectPageDetailed;
let tagInspectedControl;
let pressClassified;
let createApprovalStore;
let counter = 0;

before(async () => {
  if (!REAL) return;
  ({ chromium } = await import('playwright-core'));
  ({ runAction, endSession } = await import('./server.mjs'));
  ({ inspectPageDetailed, tagInspectedControl, pressClassified } = await import('./controls.mjs'));
  ({ createApprovalStore } = await import('./approval-tokens.mjs'));
  browser = await chromium.launch({
    executablePath: process.env.SC_CHROMIUM_PATH,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
});

after(async () => { await browser?.close(); });

function page(cardHtml, swapScript = '') {
  return `<!doctype html><html><body>
<div style="height:3000px"></div>
<div id="container">${cardHtml}</div>
<script>
  window.counts = { card: 0, danger: 0, benign: 0 };
  document.addEventListener('click', (e) => {
    const node = e.target.closest('[id]');
    const id = node && node.id;
    if (id in window.counts) window.counts[id] += 1;
  });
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
  const state = { id: `h1b-session-${counter}`, userId: 'user-a', context };
  // Record the view the model is shown, as the real protocol does, before any index-based action.
  await runAction(state, { action: 'inspect' });
  return { state, page: pg, close: () => context.close() };
}

const counts = (pg) => pg.evaluate(() => window.counts);
const attempt = (promise) => promise.then((r) => ({ r }), (e) => ({ e }));

test('(1) a benign listed control that becomes sensitive in place before the press is not pressed', { skip }, async () => {
  const { state, page: pg, close } = await open(page(
    '<button id="card">Read more</button>',
    `card.textContent = 'Delete account';`,
  ));
  try {
    const approvals = createApprovalStore();
    const outcome = await attempt(runAction(state, { action: 'click', index: listedIndex(await inspectPageDetailed(pg), 'read more') }, approvals));
    const c = await counts(pg);
    assert.equal(c.card, 0, 'the control now reads as sensitive and must not be pressed without approval');
    assert.ok(outcome.e, 'the press is refused when the classified control changed');
    assert.match(outcome.e.message, /changed|inspect/i);
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('(2) an approved sensitive listed control replaced by a different element is not pressed', { skip }, async () => {
  const { state, page: pg, close } = await open(page(
    '<button id="card">Read more: Delete account</button>',
    `const benign = document.createElement('button');
     benign.id = 'benign';
     benign.textContent = 'Read more';
     card.replaceWith(benign);`,
  ));
  try {
    const approvals = createApprovalStore();
    const index = listedIndex(await inspectPageDetailed(pg), 'delete account');
    const held = await runAction(state, { action: 'click', index }, approvals);
    assert.equal(held.needsApproval, true, 'the sensitive control needs a token');
    assert.deepEqual(await counts(pg), { card: 0, danger: 0, benign: 0 }, 'nothing pressed before approval');

    const outcome = await attempt(runAction(state, { action: 'click', index, approvalToken: held.approvalToken }, approvals));
    const c = await counts(pg);
    assert.equal(c.benign, 0, 'the unapproved replacement must not be pressed under this approval');
    assert.equal(c.card, 0, 'the approved control was replaced, so it is not pressed either');
    assert.ok(outcome.e, 'the approved press is refused when the approved control changed');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('(3a) a listed control whose label changes in place to a sensitive one, between classification and press, is refused', { skip }, async () => {
  const { state, page: pg, close } = await open(page(
    '<button id="card" aria-label="Read more">Read more</button>',
    `card.setAttribute('aria-label', 'Delete account');`,
  ));
  try {
    const approvals = createApprovalStore();
    const index = listedIndex(await inspectPageDetailed(pg), 'read more');
    const outcome = await attempt(runAction(state, { action: 'click', index }, approvals));
    assert.equal((await counts(pg)).card, 0, 'the sensitive label must not be pressed without approval');
    assert.ok(outcome.e, 'the press is refused when the label changed');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('(3b) a listed text field that becomes a password field in place is refused and nothing is typed or clicked', { skip }, async () => {
  const { state, page: pg, close } = await open(page(
    '<input id="card" type="text" aria-label="Search">',
    `card.setAttribute('type', 'password');`,
  ));
  try {
    const approvals = createApprovalStore();
    const index = listedIndex(await inspectPageDetailed(pg), 'search');
    const outcome = await attempt(runAction(state, { action: 'click', index }, approvals));
    assert.equal((await counts(pg)).card, 0, 'a field that became a password field must not be pressed');
    assert.ok(outcome.e, 'the press is refused when the control type changed');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('(3c) a control whose label changes during the press events, after the pre-press check, is refused by the press guard', { skip }, async () => {
  // The change happens on pointerdown on the control itself, so only the at-press guard can see it.
  const html = page('<button id="card">Read more</button><script>document.getElementById("card").addEventListener("pointerdown", (e) => { e.currentTarget.textContent = "Delete account"; });</script>', '');
  const { state, page: pg, close } = await open(html);
  try {
    const approvals = createApprovalStore();
    const index = listedIndex(await inspectPageDetailed(pg), 'read more');
    const outcome = await attempt(runAction(state, { action: 'click', index }, approvals));
    assert.equal((await counts(pg)).card, 0, 'the click must not land once the label changed during the press');
    assert.ok(outcome.e, 'the press is refused when the control changed during the press');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('(4a) a benign listed control is pressed exactly once, and a properly approved sensitive one is pressed once after its token', { skip }, async () => {
  const benign = await open(page('<button id="card">Read more</button>', ''));
  try {
    const approvals = createApprovalStore();
    const result = await runAction(benign.state, { action: 'click', index: listedIndex(await inspectPageDetailed(benign.page), 'read more') }, approvals);
    assert.equal(result.needsApproval, undefined);
    assert.deepEqual(await counts(benign.page), { card: 1, danger: 0, benign: 0 });
  } finally { await endSession(benign.state.id).catch(() => {}); await benign.close(); }

  const approved = await open(page('<button id="card">Read more: Delete account</button>', ''));
  try {
    const approvals = createApprovalStore();
    const index = listedIndex(await inspectPageDetailed(approved.page), 'delete account');
    const held = await runAction(approved.state, { action: 'click', index }, approvals);
    assert.equal(held.needsApproval, true);
    await runAction(approved.state, { action: 'click', index, approvalToken: held.approvalToken }, approvals);
    assert.deepEqual(await counts(approved.page), { card: 1, danger: 0, benign: 0 });
  } finally { await endSession(approved.state.id).catch(() => {}); await approved.close(); }
});

test('(4b) every control kind in the inspect list passes the identity check at press time', { skip }, async () => {
  const html = `<!doctype html><html><body>
<a id="link" href="#x">Visit the shop</a>
<button id="btn" aria-label="Open the menu">Menu</button>
<input id="field" type="text" placeholder="Your city">
<textarea id="notes" aria-label="Notes"></textarea>
<select id="pick" aria-label="Plan"><option>Basic</option><option>Pro</option></select>
<div role="tab" id="tab">Overview tab</div>
<div id="pointer" style="cursor:pointer">Pointer card</div>
<h2 id="heading">Heading card</h2>
<form><button id="inform">Inside a form</button></form>
<div id="host"></div>
<script>
  const root = document.getElementById('host').attachShadow({ mode: 'open' });
  root.innerHTML = '<button id="shadow-btn">Inside shadow</button>';
</script>
</body></html>`;
  const { state, page: pg, close } = await open(html);
  try {
    const inspected = await inspectPageDetailed(pg);
    assert.ok(inspected.targets.length >= 8, 'the fixture should list most of its controls');
    for (const target of inspected.targets) {
      // Each control must pass the press-time identity check; a mismatch here would refuse a legitimate click.
      const tagged = await tagInspectedControl(pg, target.index, target);
      assert.equal(typeof tagged.pressId, 'string', `control ${target.index} (${target.label}) must be tagged`);
      await pg.evaluate(() => { for (const n of document.querySelectorAll('[data-sc-press]')) n.removeAttribute('data-sc-press'); });
    }
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('(5) a stale inspection snapshot is refused at tagging when the live control has changed since it was inspected', { skip }, async () => {
  const { state, page: pg, close } = await open(page('<button id="card">Read more</button>', ''));
  try {
    const inspected = await inspectPageDetailed(pg);
    const index = listedIndex(inspected, 'read more');
    const snapshot = inspected.targets[index];
    // The control changes in place after the snapshot was taken, before the tag step.
    await pg.evaluate(() => { document.getElementById('card').textContent = 'Delete account'; });
    await assert.rejects(() => tagInspectedControl(pg, index, snapshot), /changed|inspect/i, 'tagging must compare against the snapshot');
    assert.equal(await pg.evaluate(() => document.querySelectorAll('[data-sc-press]').length), 0, 'a refused tag leaves no press tag behind');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

// Returns the inspect-list index of the first listed control whose label contains `needle` (case-insensitive).
function listedIndex(inspected, needle) {
  const hit = inspected.targets.find((t) => String(t.label || '').toLowerCase().includes(needle));
  if (!hit) throw new Error(`fixture must list a control labelled "${needle}"`);
  return hit.index;
}
