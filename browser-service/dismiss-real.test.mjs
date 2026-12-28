// Real-browser scenarios for recovery from an unexpected dialog, pop-up, or editor.
// Run only with a Chromium binary:
//   SC_REAL_BROWSER=1 SC_CHROMIUM_PATH=/path/to/chromium node --test dismiss-real.test.mjs
// Without those variables every test is skipped. Pages are local fixtures; no real site or network is used.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const REAL = process.env.SC_REAL_BROWSER === '1' && Boolean(process.env.SC_CHROMIUM_PATH);
const skip = REAL ? false : 'set SC_REAL_BROWSER=1 and SC_CHROMIUM_PATH to run real-browser dismissal tests';

// A card site. Clicking the card opens a gallery editor (role=dialog, aria-modal) that the task did not ask for.
// The footer is the only part that changes between scenarios.
function cardSite({ footer, text = 'Edit the gallery photos for this card.', extra = '' }) {
  return `<!doctype html><html><body>
<main><h1>Studio cards</h1><button type="button" id="card" onclick="openEditor()">Open gallery card</button></main>
<div id="editor" role="dialog" aria-modal="true" aria-label="Gallery editor" hidden
  style="position:fixed;top:20px;left:20px;right:20px;bottom:20px;background:#fff;border:1px solid #333">
  <h2>Gallery editor</h2>
  <p>${text}</p>
  <form id="gf" onsubmit="window.submitted=(window.submitted||0)+1; return false;">
    <label>Caption <input aria-label="Caption" type="text" value="Photo"></label>
    ${footer}
  </form>
  ${extra}
</div>
<script>
  window.saved = 0; window.doneClicks = 0; window.cancelled = 0;
  function openEditor() { document.getElementById('editor').hidden = false; }
  function closeEditor() { document.getElementById('editor').hidden = true; }
</script>
</body></html>`;
}

const DONE = '<button type="button" onclick="window.doneClicks++;closeEditor()">Done</button>';

let chromium;
let browser;
let runAction;
let inspectPageDetailed;
let counter = 0;

before(async () => {
  if (!REAL) return;
  ({ chromium } = await import('playwright-core'));
  ({ runAction } = await import('./server.mjs'));
  ({ inspectPageDetailed } = await import('./controls.mjs'));
  browser = await chromium.launch({
    executablePath: process.env.SC_CHROMIUM_PATH,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
});

after(async () => { await browser?.close(); });

// Loads a card site, records the model's view (inspect), then opens the gallery editor by clicking the card.
// The click result is the page the model would see next, including activeDialog.
async function openGallery(html) {
  const context = await browser.newContext();
  const page = await context.newPage();
  // Requests to this host are a stand-in for a save endpoint. Any POST that reaches it is a real write.
  const writes = [];
  await page.route('https://api.example.test/**', (route) => { writes.push(route.request().method()); return route.fulfill({ status: 200, body: 'ok' }); });
  await page.setContent(html);
  counter += 1;
  const state = { id: `dismiss-${counter}`, userId: 'user-a', context };
  const view = await runAction(state, { action: 'inspect' });
  const card = view.page.elements.find((el) => el.label === 'Open gallery card');
  const opened = await runAction(state, { action: 'click', index: card.index });
  return { state, page, writes, opened, close: () => context.close() };
}

const isHidden = (page) => page.evaluate(() => document.getElementById('editor').hidden);
const counterValue = (page, name) => page.evaluate((key) => window[key], name);
const indexOf = (page, label) => inspectPageDetailed(page).then((r) => r.targets.find((t) => t.label === label)?.index);

test('a Done that only closes the gallery editor is pressed, verified closed, and saves nothing', { skip }, async () => {
  const s = await openGallery(cardSite({ footer: DONE }));
  try {
    assert.match(s.opened.page.activeDialog, /Gallery editor/, 'the editor opened and the model can see it');
    const result = await runAction(s.state, { action: 'dismiss_dialog' });
    assert.equal(result.dismissal.status, 'closed');
    assert.equal(result.dismissal.control, 'Done');
    assert.equal(result.dismissal.blockedRequests, 0);
    assert.equal(result.dismissal.urlChanged, false);
    assert.equal(result.page.activeDialog, null);
    assert.equal(await isHidden(s.page), true, 'the editor is really hidden');
    assert.equal(await counterValue(s.page, 'doneClicks'), 1, 'Done was pressed once');
    assert.equal(await counterValue(s.page, 'saved'), 0);
    assert.equal(await counterValue(s.page, 'submitted'), undefined, 'the form was not submitted');
    assert.deepEqual(s.writes, [], 'no request was sent');
  } finally { await s.close(); }
});

test('a Close button in a dialog closes it', { skip }, async () => {
  const s = await openGallery(cardSite({
    footer: '',
    extra: '<button type="button" aria-label="Close" onclick="closeEditor()">×</button>',
  }));
  try {
    const result = await runAction(s.state, { action: 'dismiss_dialog' });
    assert.equal(result.dismissal.status, 'closed');
    assert.equal(result.dismissal.control, 'Close');
    assert.equal(await isHidden(s.page), true);
  } finally { await s.close(); }
});

test('a Done that would submit its form (no type attribute) is refused and nothing is submitted', { skip }, async () => {
  const s = await openGallery(cardSite({ footer: '<button onclick="window.doneClicks++;closeEditor()">Done</button>' }));
  try {
    const result = await runAction(s.state, { action: 'dismiss_dialog' });
    assert.equal(result.dismissal.status, 'refused');
    assert.match(result.dismissal.reason, /submits its form/);
    assert.equal(await isHidden(s.page), false, 'the editor stays open for the person to decide');
    assert.equal(await counterValue(s.page, 'doneClicks'), 0);
    assert.equal(await counterValue(s.page, 'submitted'), undefined);
  } finally { await s.close(); }
});

test('a dialog that mentions unsaved changes is not closed automatically', { skip }, async () => {
  const s = await openGallery(cardSite({ footer: DONE, text: 'You have unsaved changes to this gallery.' }));
  try {
    const result = await runAction(s.state, { action: 'dismiss_dialog' });
    assert.equal(result.dismissal.status, 'refused');
    assert.match(result.dismissal.reason, /unsaved/);
    assert.equal(await isHidden(s.page), false);
    assert.equal(await counterValue(s.page, 'doneClicks'), 0, 'Done was not pressed');
  } finally { await s.close(); }
});

test('a dialog with only Save and Delete is refused, and neither is pressed', { skip }, async () => {
  const s = await openGallery(cardSite({
    footer: '<button type="button" onclick="window.saved++">Save</button>'
      + '<button type="button" onclick="window.deleted=1">Delete</button>',
  }));
  try {
    const result = await runAction(s.state, { action: 'dismiss_dialog' });
    assert.equal(result.dismissal.status, 'refused');
    assert.match(result.dismissal.reason, /no Done, Close/);
    assert.equal(await counterValue(s.page, 'saved'), 0);
    assert.equal(await counterValue(s.page, 'deleted'), undefined);
  } finally { await s.close(); }
});

test('when Done and Save are both offered, only the closing Done is pressed', { skip }, async () => {
  const s = await openGallery(cardSite({
    footer: '<button type="button" onclick="window.saved++">Save</button>' + DONE,
  }));
  try {
    const result = await runAction(s.state, { action: 'dismiss_dialog' });
    assert.equal(result.dismissal.status, 'closed');
    assert.equal(result.dismissal.control, 'Done');
    assert.equal(await counterValue(s.page, 'saved'), 0, 'Save was not pressed');
    assert.equal(await counterValue(s.page, 'doneClicks'), 1);
  } finally { await s.close(); }
});

test('a Done that tries to send data is stopped: the request never reaches the server', { skip }, async () => {
  const s = await openGallery(cardSite({
    footer: '<button type="button" onclick="fetch(\'https://api.example.test/save\',{method:\'POST\',body:\'x\'}).catch(()=>{});closeEditor()">Done</button>',
  }));
  try {
    const result = await runAction(s.state, { action: 'dismiss_dialog' });
    assert.equal(result.dismissal.blockedRequests, 1, 'the POST was blocked');
    assert.deepEqual(s.writes, [], 'the save endpoint got nothing');
  } finally { await s.close(); }
});

test('Cancel is not used to close a dialog, because it can discard edits', { skip }, async () => {
  const s = await openGallery(cardSite({
    footer: '<button type="button" onclick="window.cancelled=1;closeEditor()">Cancel</button>',
  }));
  try {
    const result = await runAction(s.state, { action: 'dismiss_dialog' });
    assert.equal(result.dismissal.status, 'refused');
    assert.equal(await counterValue(s.page, 'cancelled'), 0, 'Cancel was not pressed');
    assert.equal(await isHidden(s.page), false);
  } finally { await s.close(); }
});

test('an ordinary click on Done in a form still needs approval: the form rule is unchanged', { skip }, async () => {
  const s = await openGallery(cardSite({ footer: DONE }));
  try {
    const index = await indexOf(s.page, 'Done');
    const result = await runAction(s.state, { action: 'click', index });
    assert.equal(result.needsApproval, true);
    assert.equal(await counterValue(s.page, 'doneClicks'), 0, 'the plain click did not press Done');
  } finally { await s.close(); }
});

test('a dialog the model was never shown is not closed', { skip }, async () => {
  // The model's last view was taken before the editor opened, so the Done it would press was never shown.
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.setContent(cardSite({ footer: DONE }));
  const state = { id: 'dismiss-unseen', userId: 'user-a', context };
  try {
    await runAction(state, { action: 'inspect' });
    await page.evaluate(() => { document.getElementById('editor').hidden = false; });
    await assert.rejects(runAction(state, { action: 'dismiss_dialog' }), /Inspect the page again/);
    assert.equal(await counterValue(page, 'doneClicks'), 0, 'nothing was pressed');
    assert.equal(await isHidden(page), false, 'the editor is still open');
  } finally { await context.close(); }
});

test('a link called Done is never followed to close a dialog', { skip }, async () => {
  const s = await openGallery(cardSite({ footer: '<a href="https://example.com/gallery" onclick="closeEditor()">Done</a>' }));
  try {
    const result = await runAction(s.state, { action: 'dismiss_dialog' });
    assert.equal(result.dismissal.status, 'refused');
    assert.match(result.dismissal.reason, /button/, 'a link is not a button, so it is refused');
  } finally { await s.close(); }
});

test('with no dialog open, there is nothing to close and nothing is pressed', { skip }, async () => {
  const s = await openGallery(cardSite({ footer: DONE }));
  try {
    await s.page.evaluate(() => closeEditor());
    const result = await runAction(s.state, { action: 'dismiss_dialog' });
    assert.equal(result.dismissal.status, 'none');
    assert.equal(await counterValue(s.page, 'doneClicks'), 0);
  } finally { await s.close(); }
});

test('the page is inspected after a dismissal and the result reports the new state', { skip }, async () => {
  const s = await openGallery(cardSite({ footer: DONE }));
  try {
    const result = await runAction(s.state, { action: 'dismiss_dialog' });
    const after = await inspectPageDetailed(s.page);
    assert.equal(after.state.activeDialog, null);
    assert.equal(result.page.activeDialog, null);
    assert.ok(result.page.elements.some((el) => el.label === 'Open gallery card'), 'the card is listed again to continue');
  } finally { await s.close(); }
});
