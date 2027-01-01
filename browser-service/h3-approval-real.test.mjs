// Real-browser tests for the H-3 approval-token protocol. Run only with a Chromium binary:
//   SC_REAL_BROWSER=1 SC_CHROMIUM_PATH=/path/to/chromium node --test h3-approval-real.test.mjs
// Without those variables every test is skipped, so the mocked suite stays fast and offline.
// These drive runAction against local fixture pages. They do not contact Hyperbrowser or Supabase.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const REAL = process.env.SC_REAL_BROWSER === '1' && Boolean(process.env.SC_CHROMIUM_PATH);
const skip = REAL ? false : 'set SC_REAL_BROWSER=1 and SC_CHROMIUM_PATH to run real-browser approval tests';

const FIXTURE = `<!doctype html><html><body>
<main id="a"><form><button id="pub" type="button" onclick="window.clicks=(window.clicks||0)+1;document.title='PUBLISHED'">Publish</button></form></main>
<section id="b"></section>
<label>Email <input id="mail" aria-label="Email address" type="text"></label>
<label>Plan <select id="plan" aria-label="Plan"><option>Basic</option><option>Delete account</option><option>Remove account</option></select></label>
<label>Pin <input id="pw" type="password" aria-label="Pin code"></label>
<label>Upload notes <input id="up" type="file"></label>
<button id="search" type="button" onclick="window.searched=(window.searched||0)+1">Search</button>
<div id="host"></div>
<script>
  window.clicks = 0;
  const root = document.getElementById('host').attachShadow({ mode: 'open' });
  root.innerHTML = '<button id="sh" type="button" onclick="window.clicks=(window.clicks||0)+1;document.title=\\'SHADOW\\'">Send message</button>';
</script>
</body></html>`;

let chromium;
let browser;
let runAction;
let endSession;
let browserApprovals;
let inspectPageDetailed;
let createApprovalStore;

before(async () => {
  if (!REAL) return;
  ({ chromium } = await import('playwright-core'));
  ({ runAction, endSession, browserApprovals } = await import('./server.mjs'));
  ({ inspectPageDetailed } = await import('./controls.mjs'));
  ({ createApprovalStore } = await import('./approval-tokens.mjs'));
  browser = await chromium.launch({
    executablePath: process.env.SC_CHROMIUM_PATH,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
});

after(async () => { await browser?.close(); });

let counter = 0;
async function fixture(userId = 'user-a') {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.setContent(FIXTURE);
  counter += 1;
  const state = { id: `session-${counter}`, userId, context };
  // Record the view the model is shown, as the real protocol does, before any index-based action.
  await runAction(state, { action: 'inspect' });
  return { state, page, close: () => context.close() };
}

const indexOf = async (page, label) => (await inspectPageDetailed(page)).targets.find((t) => t.label === label)?.index;
const clicks = (page) => page.evaluate(() => window.clicks);
const titleOf = (page) => page.title();

test('client approved:true and expectLabel never make a consequential click run', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const index = await indexOf(page, 'Publish');
    const result = await runAction(state, { action: 'click', index, approved: true, expectLabel: 'Publish' });
    assert.equal(result.needsApproval, true);
    assert.equal(await clicks(page), 0, 'the click did not happen');
    assert.equal(await titleOf(page), '');
  } finally { await close(); }
});

test('a valid token runs the approved click once; a replay is refused and does not click', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const index = await indexOf(page, 'Publish');
    const first = await runAction(state, { action: 'click', index });
    assert.equal(first.needsApproval, true);
    assert.match(first.approvalToken, /^[A-Za-z0-9_-]{40,}$/);
    const ok = await runAction(state, { action: 'click', index, approvalToken: first.approvalToken });
    assert.equal(ok.needsApproval, undefined);
    assert.equal(await clicks(page), 1);
    const replay = await runAction(state, { action: 'click', index, approvalToken: first.approvalToken });
    assert.equal(replay.needsApproval, true, 'replay asks again');
    assert.equal(await clicks(page), 1, 'replay did not click');
  } finally { await close(); }
});

test('a token issued to one user or session is refused for another', { skip }, async () => {
  const owner = await fixture('user-a');
  const other = await fixture('user-b');
  try {
    const index = await indexOf(owner.page, 'Publish');
    const { approvalToken } = await runAction(owner.state, { action: 'click', index });
    const crossUser = await runAction(other.state, { action: 'click', index, approvalToken });
    assert.equal(crossUser.needsApproval, true);
    assert.equal(await clicks(owner.page), 0);
    assert.equal(await clicks(other.page), 0);
    const crossSession = await runAction({ ...owner.state, id: 'other-session' }, { action: 'click', index, approvalToken: (await runAction(owner.state, { action: 'click', index })).approvalToken });
    assert.equal(crossSession.needsApproval, true);
    assert.equal(await clicks(owner.page), 0);
  } finally { await owner.close(); await other.close(); }
});

test('an expired token is refused', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const approvals = createApprovalStore({ ttlMs: 50 });
    const index = await indexOf(page, 'Publish');
    const { approvalToken } = await runAction(state, { action: 'click', index }, approvals);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const late = await runAction(state, { action: 'click', index, approvalToken }, approvals);
    assert.equal(late.needsApproval, true);
    assert.equal(await clicks(page), 0);
  } finally { await close(); }
});

test('a control moved to another container is refused; the same-container replacement is accepted (documented limit)', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const index = await indexOf(page, 'Publish');
    const { approvalToken } = await runAction(state, { action: 'click', index });
    await page.evaluate(() => document.getElementById('b').appendChild(document.getElementById('pub')));
    await runAction(state, { action: 'inspect' });
    const moved = await runAction(state, { action: 'click', index: await indexOf(page, 'Publish'), approvalToken });
    assert.equal(moved.needsApproval, true, 'a moved control is a different target');
    assert.equal(await clicks(page), 0);

    // Documented limit: an identical control rebuilt at the same DOM path is treated as the same target.
    await page.evaluate(() => {
      const old = document.getElementById('pub');
      const fresh = old.cloneNode(true);
      old.replaceWith(fresh);
    });
    await runAction(state, { action: 'inspect' });
    const again = await runAction(state, { action: 'click', index: await indexOf(page, 'Publish'), approvalToken: (await runAction(state, { action: 'click', index: await indexOf(page, 'Publish') })).approvalToken });
    assert.equal(again.needsApproval, undefined, 'same path: accepted by design');
  } finally { await close(); }
});

test('the typed value is bound: a token for one text does not type another', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const index = await indexOf(page, 'Email address');
    const first = await runAction(state, { action: 'type', index, text: 'a@example.test' });
    assert.equal(first.needsApproval, true);
    const swapped = await runAction(state, { action: 'type', index, text: 'b@example.test', approvalToken: first.approvalToken });
    assert.equal(swapped.needsApproval, true);
    assert.equal(await page.inputValue('#mail'), '', 'nothing was typed');
    // The token for the first text was burned by the refused swap; the owner gets a fresh one for that text.
    const again = await runAction(state, { action: 'type', index, text: 'a@example.test' });
    assert.equal(again.needsApproval, true);
    const ok = await runAction(state, { action: 'type', index, text: 'a@example.test', approvalToken: again.approvalToken });
    assert.equal(ok.needsApproval, undefined);
    assert.equal(await page.inputValue('#mail'), 'a@example.test');
  } finally { await close(); }
});

test('the chosen option is bound: approval for one option does not select another', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const index = await indexOf(page, 'Plan');
    const first = await runAction(state, { action: 'select_option', index, option: 'Delete account' });
    assert.equal(first.needsApproval, true);
    const other = await runAction(state, { action: 'select_option', index, option: 'Remove account', approvalToken: first.approvalToken });
    assert.equal(other.needsApproval, true);
    assert.equal(await page.inputValue('#plan'), 'Basic', 'no option was chosen');
    const again = await runAction(state, { action: 'select_option', index, option: 'Delete account' });
    assert.equal(again.needsApproval, true);
    const ok = await runAction(state, { action: 'select_option', index, option: 'Delete account', approvalToken: again.approvalToken });
    assert.equal(ok.needsApproval, undefined);
    assert.equal(await page.inputValue('#plan'), 'Delete account');
  } finally { await close(); }
});

test('two concurrent requests with one token: exactly one runs', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const index = await indexOf(page, 'Publish');
    const { approvalToken } = await runAction(state, { action: 'click', index });
    const results = await Promise.all([
      runAction(state, { action: 'click', index, approvalToken }),
      runAction(state, { action: 'click', index, approvalToken }),
    ]);
    assert.equal(results.filter((r) => r.needsApproval).length, 1, 'one request is refused');
    assert.equal(await clicks(page), 1, 'exactly one click');
  } finally { await close(); }
});

test('a control inside an open shadow root is inspected, approved by token, and identified by its host path', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const inspected = await inspectPageDetailed(page);
    const shadow = inspected.targets.find((t) => t.label === 'Send message');
    assert.ok(shadow, 'the shadow-root control is inspected');
    assert.equal(inspected.state.elements.some((e) => 'pathHash' in e), false, 'identity stays internal');
    const { approvalToken } = await runAction(state, { action: 'click', index: shadow.index });
    assert.ok(approvalToken);
    await page.evaluate(() => document.getElementById('b').appendChild(document.getElementById('host')));
    await runAction(state, { action: 'inspect' });
    const moved = await runAction(state, { action: 'click', index: (await indexOf(page, 'Send message')), approvalToken });
    assert.equal(moved.needsApproval, true, 'moving the shadow host changes the target');
    assert.equal(await clicks(page), 0);
    const fresh = await runAction(state, { action: 'click', index: await indexOf(page, 'Send message') });
    const ok = await runAction(state, { action: 'click', index: await indexOf(page, 'Send message'), approvalToken: fresh.approvalToken });
    assert.equal(ok.needsApproval, undefined);
    assert.equal(await clicks(page), 1);
    assert.equal(await titleOf(page), 'SHADOW');
  } finally { await close(); }
});

test('a point click on a consequential control needs a token and runs with the same token and point', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const box = await page.locator('#pub').boundingBox();
    const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    const first = await runAction(state, { action: 'click_at', ...point });
    assert.equal(first.needsApproval, true);
    assert.equal(await clicks(page), 0);
    const ok = await runAction(state, { action: 'click_at', ...point, approvalToken: first.approvalToken });
    assert.equal(ok.needsApproval, undefined);
    assert.equal(await clicks(page), 1);
  } finally { await close(); }
});

test('ending the session revokes its pending tokens', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const index = await indexOf(page, 'Publish');
    const { approvalToken } = await runAction(state, { action: 'click', index });
    await endSession(state.id, { ...state, browser: { close: async () => {} } });
    const after = await runAction(state, { action: 'click', index, approvalToken });
    assert.equal(after.needsApproval, true, 'the revoked token is refused');
    assert.equal(await clicks(page), 0);
  } finally { await close(); }
});

test('the public page state never exposes approval tokens, DOM paths, or identity hashes', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const index = await indexOf(page, 'Publish');
    const issued = await runAction(state, { action: 'click', index });
    const publicState = JSON.stringify((await inspectPageDetailed(page)).state);
    assert.equal(publicState.includes(issued.approvalToken), false);
    assert.equal(/pathHash|valueHash|"path"/.test(publicState), false);
    assert.equal(publicState.includes('#shadow'), false);
    assert.equal(publicState.includes('div[') || publicState.includes('main['), false);
    assert.equal(JSON.stringify(issued).includes(issued.approvalToken), true, 'the token is returned only in approvalToken');
    assert.equal(issued.reason.includes(issued.approvalToken), false);
  } finally { await close(); }
});

// ── Point clicks on password and file fields are human-only (H-3 follow-up) ──────────────────────

async function centreOf(page, selector) {
  const box = await page.locator(selector).boundingBox();
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

test('a point click on a password input is refused for the person, issues no token, and types nothing', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const approvals = createApprovalStore();
    const point = await centreOf(page, '#pw');
    const held = await runAction(state, { action: 'click_at', ...point }, approvals);
    assert.equal(held.needsHuman, true);
    assert.equal(held.needsApproval, undefined);
    assert.equal(held.approvalToken, undefined);
    assert.equal(approvals.size, 0, 'no token was issued');
    assert.equal(await page.inputValue('#pw'), '');
  } finally { await close(); }
});

test('a point click on a file input is refused for the person and issues no token', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const approvals = createApprovalStore();
    const point = await centreOf(page, '#up');
    const held = await runAction(state, { action: 'click_at', ...point }, approvals);
    assert.equal(held.needsHuman, true);
    assert.equal(held.approvalToken, undefined);
    assert.equal(approvals.size, 0);
  } finally { await close(); }
});

test('a point on a label that wraps a file input, under a harmless name, is also refused for the person', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const approvals = createApprovalStore();
    const point = await page.locator('label', { hasText: 'Upload notes' }).boundingBox();
    const held = await runAction(state, { action: 'click_at', x: Math.round(point.x + 4), y: Math.round(point.y + point.height / 2) }, approvals);
    assert.equal(held.needsHuman, true);
    assert.equal(held.approvalToken, undefined);
    assert.equal(approvals.size, 0);
  } finally { await close(); }
});

test('a token issued for an ordinary control cannot be replayed onto a password input', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const approvals = createApprovalStore();
    const publish = await centreOf(page, '#pub');
    const { approvalToken } = await runAction(state, { action: 'click_at', ...publish }, approvals);
    assert.ok(approvalToken);
    const pw = await centreOf(page, '#pw');
    const attempt = await runAction(state, { action: 'click_at', ...pw, approvalToken }, approvals);
    assert.equal(attempt.needsHuman, true);
    assert.equal(await clicks(page), 0, 'nothing was clicked');
  } finally { await close(); }
});

test('ordinary point clicks still run without any approval', { skip }, async () => {
  const { state, page, close } = await fixture();
  try {
    const approvals = createApprovalStore();
    const point = await centreOf(page, '#search');
    const result = await runAction(state, { action: 'click_at', ...point }, approvals);
    assert.equal(result.needsApproval, undefined);
    assert.equal(result.needsHuman, undefined);
    assert.equal(await page.evaluate(() => window.searched), 1);
    assert.equal(approvals.size, 0, 'no token was needed');
  } finally { await close(); }
});
