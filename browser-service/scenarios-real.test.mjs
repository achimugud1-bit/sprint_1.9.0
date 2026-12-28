// Website-independent scenarios for autonomous web work and recovery. Each scenario is a different small site,
// reached through its own address. Nothing here is specific to one product: the server must handle all of them
// with the same generic rules (observe, settle, verify, approve consequential controls).
// Run only with a Chromium binary:
//   SC_REAL_BROWSER=1 SC_CHROMIUM_PATH=/path/to/chromium node --test scenarios-real.test.mjs
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const REAL = process.env.SC_REAL_BROWSER === '1' && Boolean(process.env.SC_CHROMIUM_PATH);
const skip = REAL ? false : 'set SC_REAL_BROWSER=1 and SC_CHROMIUM_PATH to run real-browser scenarios';
const HOST = 'https://site.example.test';

let chromium;
let browser;
let runAction;
let browserApprovals;
let inspectPageDetailed;
let counter = 0;

before(async () => {
  if (!REAL) return;
  ({ chromium } = await import('playwright-core'));
  ({ runAction, browserApprovals } = await import('./server.mjs'));
  ({ inspectPageDetailed } = await import('./controls.mjs'));
  browser = await chromium.launch({
    executablePath: process.env.SC_CHROMIUM_PATH,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
});

after(async () => { await browser?.close(); });

/**
 * A site served from routes. `pages` maps a path to { html, status?, delayMs?, failApi? }. Any other request
 * to the site is a 404. Writes to /api/* are counted, so a scenario can prove whether a save really happened.
 */
async function site(pages) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const writes = [];
  await context.route(`${HOST}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/api/')) {
      if (route.request().method() !== 'GET') writes.push(`${route.request().method()} ${url.pathname}`);
      const entry = pages[url.pathname];
      if (entry?.delayMs) await new Promise((resolve) => setTimeout(resolve, entry.delayMs));
      if (entry?.fail) return route.abort('connectionfailed');
      if (entry?.body) return route.fulfill({ status: 200, contentType: 'text/html', body: entry.body });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    }
    const entry = pages[url.pathname] ?? { html: '<h1>Not found</h1>', status: 404 };
    if (entry.delayMs) await new Promise((resolve) => setTimeout(resolve, entry.delayMs));
    return route.fulfill({ status: entry.status ?? 200, contentType: 'text/html', body: entry.html });
  });
  counter += 1;
  const state = { id: `scenario-${counter}`, userId: 'user-a', context };
  return { state, page, writes, close: () => context.close() };
}

async function open(s, path = '/') {
  const response = await s.page.goto(`${HOST}${path}`, { waitUntil: 'domcontentloaded' });
  await runAction(s.state, { action: 'inspect' });
  return response?.status();
}

const indexOf = async (page, label) => (await inspectPageDetailed(page)).targets.find((t) => t.label === label)?.index;
const textOf = (page) => page.evaluate(() => document.body.innerText);

// Consequential controls stop for approval first, then run once with the server-issued token.
async function approvedClick(s, label) {
  const index = await indexOf(s.page, label);
  const first = await runAction(s.state, { action: 'click', index });
  assert.equal(first.needsApproval, true, `${label} needs approval`);
  return runAction(s.state, { action: 'click', index, approvalToken: first.approvalToken });
}

// ---- 1. An unfamiliar multi-step editing site: add a project, save it, verify it appears. ----
const PORTFOLIO = `<!doctype html><html><body>
<h1>Studio portfolio</h1>
<ul id="list"><li>Existing project</li></ul>
<button type="button" onclick="document.getElementById('form').hidden=false">Add project</button>
<div id="form" hidden>
  <label>Project name <input aria-label="Project name" type="text" id="name"></label>
  <button type="button" onclick="addProject()">Save project</button>
</div>
<p id="status"></p>
<script>
  function addProject() {
    const name = document.getElementById('name').value.trim();
    if (!name) { document.getElementById('status').textContent = 'Enter a name.'; return; }
    const li = document.createElement('li'); li.textContent = name;
    document.getElementById('list').appendChild(li);
    document.getElementById('form').hidden = true;
    document.getElementById('status').textContent = 'Project saved.';
  }
</script></body></html>`;

test('multi-step editing: add a project, approve the save, and verify the list shows it', { skip }, async () => {
  const s = await site({ '/': { html: PORTFOLIO } });
  try {
    await open(s);
    const opened = await runAction(s.state, { action: 'click', index: await indexOf(s.page, 'Add project') });
    assert.equal(opened.change.changed, true, 'the form appeared and the change was observed');
    const field = await indexOf(s.page, 'Project name');
    await runAction(s.state, { action: 'type', index: field, text: 'Lake house' });
    const saved = await approvedClick(s, 'Save project');
    assert.equal(saved.change.textChanged, true);
    assert.match(await textOf(s.page), /Lake house/, 'verified: the new project is on the page');
    assert.match(saved.page.text, /Project saved/);
  } finally { await s.close(); }
});

// ---- 2. Nested menu and dialog: open a menu, open a dialog from it, choose an option, verify. ----
const MENU_SITE = `<!doctype html><html><body>
<h1>Build a page</h1>
<button type="button" onclick="document.getElementById('menu').hidden=false">Sections</button>
<div id="menu" hidden role="menu">
  <button type="button" role="menuitem" onclick="document.getElementById('picker').hidden=false">Add section</button>
</div>
<div id="picker" role="dialog" aria-modal="true" aria-label="Choose a section" hidden>
  <h2>Choose a section</h2>
  <button type="button" onclick="pick('Text block')">Text block</button>
  <button type="button" onclick="pick('Contact buttons')">Contact buttons</button>
</div>
<ol id="page"></ol>
<script>
  function pick(name) {
    const li = document.createElement('li'); li.textContent = name + ' added';
    document.getElementById('page').appendChild(li);
    document.getElementById('picker').hidden = true;
    document.getElementById('menu').hidden = true;
  }
</script></body></html>`;

test('nested menu and dialog: a menu opens a dialog, an option is chosen, and the result is verified', { skip }, async () => {
  const s = await site({ '/': { html: MENU_SITE } });
  try {
    await open(s);
    await runAction(s.state, { action: 'click', index: await indexOf(s.page, 'Sections') });
    const menuOpen = await runAction(s.state, { action: 'click', index: await indexOf(s.page, 'Add section') });
    assert.equal(menuOpen.change.dialogOpened, 'Choose a section', 'the dialog that opened is reported');
    const chosen = await runAction(s.state, { action: 'click_text', text: 'Contact buttons' });
    assert.equal(chosen.change.dialogClosed, true);
    assert.match(await textOf(s.page), /Contact buttons added/, 'verified: the section is on the page');
  } finally { await s.close(); }
});

// ---- 3. Accidental navigation: a click opens an unintended page, which is detected and undone. ----
const NAV_SITE = `<!doctype html><html><body>
<h1>Our site</h1>
<a href="${HOST}/pricing">Pricing</a>
<a href="${HOST}/services">Services</a>
</body></html>`;

test('accidental navigation: the wrong page is detected and going back restores the original', { skip }, async () => {
  const s = await site({
    '/': { html: NAV_SITE },
    '/pricing': { html: '<h1>Pricing plans</h1>' },
    '/services': { html: '<h1>Services list</h1>' },
  });
  try {
    await open(s);
    const wrong = await runAction(s.state, { action: 'click_text', text: 'Pricing' });
    assert.equal(wrong.change.urlChanged, true);
    assert.equal(wrong.change.to, `${HOST}/pricing`);
    const back = await runAction(s.state, { action: 'go_back' });
    assert.equal(back.change.urlChanged, true);
    assert.equal(back.page.url, `${HOST}/`, 'back on the original page');
    assert.match(await textOf(s.page), /Our site/);
  } finally { await s.close(); }
});

// ---- 4. A page that changes after an action: the result waits for the change to appear. ----
const LAZY_SITE = `<!doctype html><html><body>
<h1>Gallery</h1>
<button type="button" id="load">Load photos</button>
<div id="grid"></div>
<script>
  document.getElementById('load').onclick = async () => {
    const r = await fetch('/api/photos');
    document.getElementById('grid').innerHTML = await r.text();
  };
</script></body></html>`;

test('a page that updates after an action: the result shows the new content because it waited to settle', { skip }, async () => {
  const s = await site({ '/': { html: LAZY_SITE }, '/api/photos': { delayMs: 700, body: '<p>Photo 1</p><p>Photo 2</p>' } });
  try {
    await open(s);
    const loaded = await runAction(s.state, { action: 'click', index: await indexOf(s.page, 'Load photos') });
    assert.equal(loaded.change.settled, true, 'the page settled');
    assert.match(loaded.page.text, /Photo 2/, 'the content that arrived late is in the result');
  } finally { await s.close(); }
});

// ---- 5. A page that never stops changing: the result says so instead of claiming it finished. ----
const TICKER_SITE = `<!doctype html><html><body>
<h1>Live board</h1>
<button type="button" id="go">Refresh board</button>
<p id="tick">0</p>
<script>
  let n = 0; setInterval(() => { document.getElementById('tick').textContent = String(++n) + ' updates'; }, 120);
</script></body></html>`;

test('a page that keeps changing is reported as not settled, and the wait is bounded', { skip }, async () => {
  const s = await site({ '/': { html: TICKER_SITE } });
  try {
    await open(s);
    const started = Date.now();
    const result = await runAction(s.state, { action: 'click', index: await indexOf(s.page, 'Refresh board') });
    assert.equal(result.change.settled, false, 'the page is still changing');
    assert.ok(Date.now() - started < 9000, 'the wait is bounded');
  } finally { await s.close(); }
});

// ---- 6. Navigation that fails with an error status: the result reports it, it is not a success. ----
test('a navigation that returns an error status is reported with that status', { skip }, async () => {
  const s = await site({ '/': { html: '<h1>Home</h1>' }, '/outage': { html: '<h1>Service unavailable</h1>', status: 503 } });
  try {
    await open(s);
    const result = await runAction(s.state, { action: 'navigate', url: `${HOST}/outage` });
    assert.equal(result.httpStatus, 503);
    assert.match(result.page.text, /Service unavailable/);
  } finally { await s.close(); }
});

// ---- 7. A save that fails on the network: the page shows the failure, and nothing is claimed saved. ----
const FLAKY_SITE = `<!doctype html><html><body>
<h1>Contact details</h1>
<label>Email <input aria-label="Email" type="text" id="email" value="a@example.test"></label>
<button type="button" id="saveBtn">Save changes</button>
<p id="msg"></p>
<script>
  document.getElementById('saveBtn').onclick = async () => {
    try {
      const r = await fetch('${HOST}/api/contact', { method: 'POST', body: '{}' });
      document.getElementById('msg').textContent = r.ok ? 'Saved.' : 'Could not save. Try again.';
    } catch (e) {
      document.getElementById('msg').textContent = 'Could not save. Check your connection and try again.';
    }
  };
</script></body></html>`;

test('a save that fails on the network shows the failure and is never reported as saved', { skip }, async () => {
  const s = await site({ '/': { html: FLAKY_SITE }, '/api/contact': { fail: true } });
  try {
    await open(s);
    const saved = await approvedClick(s, 'Save changes');
    assert.match(saved.page.text, /Could not save/);
    assert.doesNotMatch(saved.page.text, /(^|\n)Saved\./);
    assert.equal(s.writes.length, 1, 'the save was attempted once, with approval, and not repeated');
  } finally { await s.close(); }
});

// ---- 8. Approval workflow with final verification: a consequential publish waits for the person. ----
const PUBLISH_SITE = `<!doctype html><html><body>
<h1>Draft page</h1>
<p id="state">Status: draft</p>
<form onsubmit="return false"><button type="button" onclick="document.getElementById('state').textContent='Status: published'">Publish page</button></form>
</body></html>`;

test('a publish is held for approval, runs only once approved, and the new status is verified', { skip }, async () => {
  const s = await site({ '/': { html: PUBLISH_SITE } });
  try {
    await open(s);
    const index = await indexOf(s.page, 'Publish page');
    const held = await runAction(s.state, { action: 'click', index });
    assert.equal(held.needsApproval, true);
    assert.match(await textOf(s.page), /Status: draft/, 'nothing was published without approval');
    const done = await runAction(s.state, { action: 'click', index, approvalToken: held.approvalToken });
    assert.equal(done.needsApproval, undefined);
    assert.match(await textOf(s.page), /Status: published/, 'verified on the page after the action');
  } finally { await s.close(); }
});
