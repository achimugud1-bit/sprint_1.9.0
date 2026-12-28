// Unit tests for what an action changed. Pure: no browser needed. Browser behaviour is in scenarios-real.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeChange } from './controls.mjs';

const page = (over = {}) => ({ url: 'https://s.test/', title: 'Home', dialog: null, length: 100, head: 'Home page', busy: 0, ready: true, ...over });

test('an identical picture before and after is not a change', () => {
  const change = describeChange(page(), page());
  assert.equal(change.changed, false);
  assert.equal(change.urlChanged, false);
  assert.equal(change.from, undefined);
});

test('a new URL is reported with both addresses', () => {
  const change = describeChange(page(), page({ url: 'https://s.test/pricing', title: 'Pricing' }));
  assert.equal(change.changed, true);
  assert.equal(change.urlChanged, true);
  assert.equal(change.from, 'https://s.test/');
  assert.equal(change.to, 'https://s.test/pricing');
  assert.equal(change.titleChanged, true);
});

test('a dialog that appears is named, and one that goes away is marked closed', () => {
  const opened = describeChange(page(), page({ dialog: 'Gallery editor' }));
  assert.equal(opened.dialogOpened, 'Gallery editor');
  assert.equal(opened.dialogClosed, false);
  const closed = describeChange(page({ dialog: 'Gallery editor' }), page());
  assert.equal(closed.dialogOpened, null);
  assert.equal(closed.dialogClosed, true);
});

test('a dialog replaced by another is reported as opened, not as closed', () => {
  const change = describeChange(page({ dialog: 'Step 1' }), page({ dialog: 'Step 2' }));
  assert.equal(change.dialogOpened, 'Step 2');
  assert.equal(change.dialogClosed, false);
});

test('text that changes, even without a new length, counts as a change', () => {
  const change = describeChange(page(), page({ head: 'Home page, now saved' }));
  assert.equal(change.textChanged, true);
  assert.equal(change.changed, true);
});

test('settled is carried through so the caller can say the page was still changing', () => {
  assert.equal(describeChange(page(), page(), false).settled, false);
  assert.equal(describeChange(page(), page()).settled, true);
});
