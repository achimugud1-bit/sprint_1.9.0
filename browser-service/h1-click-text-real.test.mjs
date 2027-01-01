// H-1 regression: click_text must press the element it classified. Real-browser tests.
// Run only with a Chromium binary:
//   SC_REAL_BROWSER=1 SC_CHROMIUM_PATH=/path/to/chromium node --test h1-click-text-real.test.mjs
// Without those variables every test is skipped. These use local fixture pages only.
//
// The DOM-fallback path classifies the first visible text match, then scrolls and presses. The
// fixture swaps the classified element for another element with the same text on the first scroll.
// Replacing the node (rather than inserting beside it) makes Playwright re-resolve the text, which is
// what reproduces the defect deterministically.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const REAL = process.env.SC_REAL_BROWSER === '1' && Boolean(process.env.SC_CHROMIUM_PATH);
const skip = REAL ? false : 'set SC_REAL_BROWSER=1 and SC_CHROMIUM_PATH to run real-browser click_text tests';

let chromium;
let browser;
let runAction;
let endSession;
let inspectPageDetailed;
let createApprovalStore;
let counter = 0;

before(async () => {
  if (!REAL) return;
  ({ chromium } = await import('playwright-core'));
  ({ runAction, endSession } = await import('./server.mjs'));
  ({ inspectPageDetailed } = await import('./controls.mjs'));
  ({ createApprovalStore } = await import('./approval-tokens.mjs'));
  browser = await chromium.launch({
    executablePath: process.env.SC_CHROMIUM_PATH,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
});

after(async () => { await browser?.close(); });

// The card sits below a 3000px spacer, so the click must scroll. Clicks are counted by element id on a
// document listener, so fixture elements carry no handlers and stay off the inspect list.
// `swapScript` runs once, on the first scroll, after the element was classified.
function page(cardHtml, swapScript) {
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
  const state = { id: `h1-session-${counter}`, userId: 'user-a', context };
  // Record the view the model is shown, as the real protocol does, before any index-based action.
  await runAction(state, { action: 'inspect' });
  return { state, page: pg, close: () => context.close() };
}

const counts = (pg) => pg.evaluate(() => window.counts);

test('the benign element that was classified is not swapped for a sensitive one that gets pressed instead', { skip }, async () => {
  const { state, page: pg, close } = await open(page(
    '<div id="card">Read more</div>',
    `const danger = document.createElement('div');
     danger.id = 'danger';
     danger.textContent = 'Read more: Delete account';
     card.replaceWith(danger);`,
  ));
  try {
    // The fallback path must be the one under test: no inspect-list entry carries this text.
    const listed = (await inspectPageDetailed(pg)).targets.some((t) => /read more/i.test(t.label || ''));
    assert.equal(listed, false, 'fixture must reach the DOM-fallback path');

    const approvals = createApprovalStore();
    const outcome = await runAction(state, { action: 'click_text', text: 'read more' }, approvals).then((r) => ({ r }), (e) => ({ e }));
    const c = await counts(pg);
    assert.equal(c.danger, 0, 'the sensitive element must not be pressed without approval');
    assert.equal(c.card, 0, 'the classified element is gone, so nothing is pressed');
    assert.ok(outcome.e, 'the press is refused when the classified element was replaced');
    assert.match(outcome.e.message, /changed|inspect/i);
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('an approval for a sensitive element does not press a benign element that replaces it', { skip }, async () => {
  const { state, page: pg, close } = await open(page(
    '<div id="card">Read more: Delete account</div>',
    `const benign = document.createElement('div');
     benign.id = 'benign';
     benign.textContent = 'Read more';
     card.replaceWith(benign);`,
  ));
  try {
    const approvals = createApprovalStore();
    const held = await runAction(state, { action: 'click_text', text: 'read more' }, approvals);
    assert.equal(held.needsApproval, true, 'the sensitive element needs a token');
    assert.ok(held.approvalToken);
    assert.deepEqual(await counts(pg), { card: 0, danger: 0, benign: 0 }, 'nothing pressed before approval');

    const outcome = await runAction(state, { action: 'click_text', text: 'read more', approvalToken: held.approvalToken }, approvals).then((r) => ({ r }), (e) => ({ e }));
    const c = await counts(pg);
    assert.equal(c.benign, 0, 'the unapproved replacement must not be pressed under this approval');
    assert.equal(c.card, 0, 'the approved element was replaced, so it is not pressed either');
    assert.ok(outcome.e, 'the approved press is refused when the approved element changed');
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('without a race, a benign text click presses the element once', { skip }, async () => {
  const { state, page: pg, close } = await open(page('<div id="card">Read more</div>', ''));
  try {
    const approvals = createApprovalStore();
    const result = await runAction(state, { action: 'click_text', text: 'read more' }, approvals);
    assert.equal(result.needsApproval, undefined);
    assert.deepEqual(await counts(pg), { card: 1, danger: 0, benign: 0 });
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('without a race, an approved sensitive text click presses the approved element once', { skip }, async () => {
  const { state, page: pg, close } = await open(page('<div id="card">Read more: Delete account</div>', ''));
  try {
    const approvals = createApprovalStore();
    const held = await runAction(state, { action: 'click_text', text: 'read more' }, approvals);
    assert.equal(held.needsApproval, true);
    await runAction(state, { action: 'click_text', text: 'read more', approvalToken: held.approvalToken }, approvals);
    assert.deepEqual(await counts(pg), { card: 1, danger: 0, benign: 0 });
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});

test('a benign element whose label changes in place to a sensitive one, before the press, is refused', { skip }, async () => {
  const { state, page: pg, close } = await open(page(
    '<div id="card">Read more</div>',
    `card.textContent = 'Read more: Delete account';`,
  ));
  try {
    const approvals = createApprovalStore();
    const outcome = await runAction(state, { action: 'click_text', text: 'read more' }, approvals).then((r) => ({ r }), (e) => ({ e }));
    const c = await counts(pg);
    assert.equal(c.card, 0, 'the element now reads as sensitive and must not be pressed without approval');
    assert.ok(outcome.e, 'the press is refused when the classified element changed');
    assert.match(outcome.e.message, /changed|inspect/i);
  } finally { await endSession(state.id).catch(() => {}); await close(); }
});
