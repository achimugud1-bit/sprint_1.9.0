// Run with: node scripts/test-browser-progress.mjs
// Task progress for browser runs: the plan, verified steps, failure limit, retry rebuild, and observations.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: { contents: "export * from './src/lib/browserProgress';", resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false,
});
const { BrowserProgress, FAIL_LIMIT, MAX_PLAN_STEPS, observeBrowserResult, canResumeBrowser } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`
);

const settledChange = (over = {}) => ({
  changed: false, urlChanged: false, dialogOpened: null, dialogClosed: false, textChanged: false, settled: true, ...over,
});

test('a plan is recorded only as short, capped, non-empty steps', () => {
  const p = new BrowserProgress();
  assert.equal(p.setPlan([]).ok, false);
  assert.equal(p.setPlan(['   ']).ok, false);
  assert.equal(p.setPlan('Open the page').ok, false, 'a plan must be a list');
  assert.equal(p.setPlan(Array.from({ length: MAX_PLAN_STEPS + 1 }, (_, i) => `Step ${i}`)).ok, false);
  assert.equal(p.setPlan(['Open the site', '  Add project  ']).ok, true);
  assert.match(p.render(), /1\. \[pending\] Open the site/);
  assert.match(p.render(), /2\. \[pending\] Add project/);
});

test('the checkpoint is the last verified page and its step, and is empty until a step is verified', () => {
  const p = new BrowserProgress();
  assert.equal(p.checkpoint, null, 'no checkpoint before any verified step');
  p.setPlan(['Open the cart']);
  p.recordBrowser(true, 'Opened the cart');
  p.setVerifiedPage('https://shop.test/cart', 'Cart');
  assert.deepEqual(p.checkpoint, { url: 'https://shop.test/cart', title: 'Cart', label: 'Opened the cart' });
});

test('a step is verified only after a successful browser step, and it quotes that step', () => {
  const p = new BrowserProgress();
  p.setPlan(['Open the form', 'Save the project']);
  const early = p.completeStep(1);
  assert.equal(early.ok, false, 'nothing has succeeded yet, so nothing is verified');
  assert.match(early.message, /Step not verified/);
  p.recordBrowser(true, 'Clicked “Add project”');
  assert.equal(p.completeStep(1).ok, true);
  assert.match(p.render(), /1\. \[verified: Clicked “Add project”\] Open the form/);
  assert.equal(p.completeStep(1).ok, false, 'a verified step cannot be verified twice');
  assert.equal(p.completeStep(2).ok, false, 'the next step also needs a fresh success');
  p.recordBrowser(true, 'Typed “Lake house”');
  assert.equal(p.completeStep(2).ok, true);
  assert.match(p.render(), /Every step is verified/);
});

test('an out-of-range or unknown step is refused', () => {
  const p = new BrowserProgress();
  assert.equal(p.completeStep(1).ok, false, 'no plan yet');
  p.setPlan(['One']);
  p.recordBrowser(true, 'Clicked');
  assert.equal(p.completeStep(0).ok, false);
  assert.equal(p.completeStep(2).ok, false);
  assert.equal(p.completeStep('x').ok, false);
});

test('the task stops after the failure limit in a row, and one success resets the count', () => {
  const p = new BrowserProgress();
  for (let i = 1; i < FAIL_LIMIT; i++) p.recordBrowser(false, 'Click failed');
  assert.equal(p.stopReason, '', 'below the limit the task may keep trying');
  p.recordBrowser(true, 'Clicked');
  for (let i = 1; i < FAIL_LIMIT; i++) p.recordBrowser(false, 'Click failed');
  assert.equal(p.stopReason, '', 'a success in between resets the count');
  p.recordBrowser(false, 'Click failed');
  assert.match(p.stopReason, new RegExp(`${FAIL_LIMIT} browser steps in a row`));
});

test('the ledger is saved as a chip and rebuilt on retry, so the task continues from its last verified step', () => {
  const p = new BrowserProgress();
  p.setPlan(['Open the form', 'Save the project', 'Check the list']);
  p.recordBrowser(true, 'Clicked “Add project”');
  p.completeStep(1);
  p.setVerifiedPage('https://site.example.test/', 'Studio');
  p.noteEvent('Dialog opened: Gallery editor');
  p.recordBrowser(false, 'Click blocked');
  const chip = p.toChip();
  assert.match(chip.label, /1 of 3 steps verified/);

  // The retry sees only the saved chips, not this object.
  const rebuilt = BrowserProgress.fromChips([{ label: 'Went back', ok: true }, chip]);
  assert.equal(rebuilt.hasLedger, true);
  const text = rebuilt.render();
  assert.match(text, /1\. \[verified: Clicked “Add project”\] Open the form/);
  assert.match(text, /2\. \[pending\] Save the project/);
  assert.match(text, /Continue from step 2\. Do not repeat verified steps\./);
  assert.match(text, /Last verified page: Studio at https:\/\/site\.example\.test\//);
  assert.match(text, /Dialog opened: Gallery editor/);
  assert.match(text, /Browser steps failing in a row: 1 of 4/);
});

test('a retry with no saved progress starts with an empty ledger, and a corrupt chip does not break it', () => {
  assert.equal(BrowserProgress.fromChips([]).hasLedger, false);
  assert.equal(BrowserProgress.fromChips([{ detail: '{"ledger":not json' }]).hasLedger, false);
  assert.equal(BrowserProgress.fromChips([{ detail: '{"ledger":{"plan":"oops"}}' }]).hasLedger, false);
});

test('a page that did not load is a failure, with its status', () => {
  const observed = observeBrowserResult({ httpStatus: 503, change: settledChange({ urlChanged: true, from: 'a', to: 'b' }) });
  assert.equal(observed.failure, 'Page did not load (HTTP 503)');
  assert.match(observed.note, /not the page the task needs/);
});

test('a page that moved, a dialog that opened, and a page still changing are each described for the model', () => {
  const moved = observeBrowserResult({ change: settledChange({ changed: true, urlChanged: true, from: 'https://s.test/', to: 'https://s.test/pricing' }) });
  assert.match(moved.note, /moved from https:\/\/s\.test\/ to https:\/\/s\.test\/pricing/);
  assert.match(moved.note, /browser_go_back/);
  assert.equal(moved.event, 'Opened https://s.test/pricing');
  assert.equal(moved.failure, undefined, 'moving is not a failure by itself');

  const dialog = observeBrowserResult({ change: settledChange({ changed: true, dialogOpened: 'Gallery editor' }) });
  assert.match(dialog.note, /browser_dismiss_dialog/);
  assert.equal(dialog.event, 'Dialog opened: Gallery editor');

  const busy = observeBrowserResult({ change: settledChange({ changed: true, settled: false }) });
  assert.match(busy.note, /still changing/);
});

test('no visible change is reported as unverified, never as success', () => {
  const quiet = observeBrowserResult({ change: settledChange() });
  assert.match(quiet.note, /No visible change/);
  assert.match(quiet.note, /Do not assume it worked/);
  assert.equal(quiet.failure, undefined, 'not a failure, but the model must check');
  assert.deepEqual(observeBrowserResult({}), { note: '' });
});

test('a retry resumes browser work only with saved browser progress, an action turn, and app control on', () => {
  assert.equal(canResumeBrowser({ hasSavedProgress: true, mode: 'action', controlOn: true }), true);
  assert.equal(canResumeBrowser({ hasSavedProgress: false, mode: 'action', controlOn: true }), false, 'an app-write retry has no browser progress');
  assert.equal(canResumeBrowser({ hasSavedProgress: true, mode: 'chat', controlOn: true }), false);
  assert.equal(canResumeBrowser({ hasSavedProgress: true, mode: 'action', controlOn: false }), false, 'the Settings kill switch still wins');
});
