// REAL-BROWSER tests: the read-only context reads must not tag controls or change what a click may use.
// Run only with a Chromium binary:
//   SC_REAL_BROWSER=1 SC_CHROMIUM_PATH=/path/to/chromium node --test browser-context-real.test.mjs
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const REAL = process.env.SC_REAL_BROWSER === '1' && Boolean(process.env.SC_CHROMIUM_PATH);
const skip = REAL ? false : 'set SC_REAL_BROWSER=1 and SC_CHROMIUM_PATH to run real-browser context checks';

let browser;
let runAction;
let tabsSnapshot;
let quickSnapshot;
let counter = 0;

before(async () => {
  if (!REAL) return;
  const { chromium } = await import('playwright-core');
  ({ runAction, tabsSnapshot } = await import('./server.mjs'));
  ({ quickSnapshot } = await import('./controls.mjs'));
  browser = await chromium.launch({
    executablePath: process.env.SC_CHROMIUM_PATH,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
});

after(async () => { await browser?.close(); });

async function fresh(html) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.setContent(html);
  counter += 1;
  return { state: { id: `context-${counter}`, userId: 'user-a', context }, page, close: () => context.close() };
}

test('a read-only context read tags no control and records no view', { skip }, async () => {
  const s = await fresh('<title>Draft</title><button>Save draft</button>');
  try {
    assert.equal(await s.page.locator('[data-sprint-id]').count(), 0);
    assert.equal(s.state.view, undefined, 'no view recorded before any inspection');
    const snap = await quickSnapshot(s.page);
    const tabs = await tabsSnapshot(s.state);
    assert.equal(snap.title, 'Draft');
    assert.equal(tabs.tabCount, 1);
    assert.equal(await s.page.locator('[data-sprint-id]').count(), 0, 'the read did not tag a control');
    assert.equal(s.state.view, undefined, 'the read did not record a view that a later click could use');
  } finally {
    await s.close();
  }
});

test('a read after an inspection leaves the recorded view and the tags exactly as they were', { skip }, async () => {
  const s = await fresh('<title>Form</title><button>Next</button>');
  try {
    await runAction(s.state, { action: 'inspect' });
    const viewBefore = s.state.view;
    const tagsBefore = await s.page.locator('[data-sprint-id]').count();
    assert.ok(viewBefore?.length >= 1, 'inspection recorded the control');
    await quickSnapshot(s.page);
    await tabsSnapshot(s.state);
    assert.equal(s.state.view, viewBefore, 'the same recorded view is kept');
    assert.equal(await s.page.locator('[data-sprint-id]').count(), tagsBefore);
  } finally {
    await s.close();
  }
});

test('the visible dialog is reported by the read-only check, and only when it is shown', { skip }, async () => {
  const s = await fresh('<title>Editor</title><div role="dialog" aria-label="Unsaved changes"><p>Leave?</p></div>');
  try {
    const snap = await quickSnapshot(s.page);
    assert.equal(snap.dialog, 'Unsaved changes');
  } finally {
    await s.close();
  }
  const hidden = await fresh('<title>Editor</title><div role="dialog" style="display:none">Hidden</div>');
  try {
    assert.equal((await quickSnapshot(hidden.page)).dialog, null, 'a hidden dialog is not reported');
  } finally {
    await hidden.close();
  }
});

test('tab listing: two real tabs, the last one is active, and its title is read', { skip }, async () => {
  const s = await fresh('<title>First</title><p>one</p>');
  try {
    const second = await s.state.context.newPage();
    await second.setContent('<title>Second</title><p>two</p>');
    const tabs = await tabsSnapshot(s.state);
    assert.equal(tabs.tabCount, 2);
    assert.equal(tabs.tabs.length, 2);
    assert.equal(tabs.tabs[1].active, true);
    assert.equal(tabs.tabs[1].title, 'Second');
    assert.equal(tabs.tabs[0].active, false);
  } finally {
    await s.close();
  }
});
