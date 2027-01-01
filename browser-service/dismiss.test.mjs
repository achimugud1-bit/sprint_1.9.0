// Unit tests for recovery from unexpected dialogs. These run without a browser.
// The real-browser scenarios that drive runAction("dismiss_dialog") are in dismiss-real.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dismissalDecision, dismissRank, isDismissLabel } from './policy.mjs';

const inDialog = (over = {}) => ({
  tag: 'button', type: 'button', role: 'button', label: 'Done', inDialog: true,
  formId: true, submits: false, disabled: false, href: '', ...over,
});

test('only plain closing words are recognised as dismiss labels', () => {
  for (const label of ['Done', 'Close', 'close dialog', 'Dismiss', 'Not now', 'No thanks', 'Got it', 'Skip', 'done.']) {
    assert.equal(isDismissLabel(label), true, label);
  }
  // Cancel and Back are left out on purpose; so is anything that says what it does to the content.
  for (const label of ['Cancel', 'Back', 'OK', 'Save', 'Publish', 'Delete', 'Done saving', 'Discard changes', 'Close and publish', '']) {
    assert.equal(isDismissLabel(label), false, label);
  }
});

test('a plain Done button inside the open dialog may close it, even inside a form', () => {
  assert.deepEqual(dismissalDecision(inDialog(), 'Gallery editor'), { dismiss: true });
  assert.deepEqual(dismissalDecision(inDialog({ label: 'Close', formId: false }), 'Editor'), { dismiss: true });
});

test('a Done that would submit its form, or is a link, or sits outside the dialog is refused', () => {
  assert.equal(dismissalDecision(inDialog({ submits: true })).dismiss, false);
  assert.equal(dismissalDecision(inDialog({ tag: 'a', href: 'https://example.com/save', role: 'link' })).dismiss, false);
  assert.equal(dismissalDecision(inDialog({ inDialog: false })).dismiss, false);
  assert.equal(dismissalDecision(inDialog({ disabled: true })).dismiss, false);
});

test('a dialog that mentions unsaved changes is left to the person', () => {
  for (const text of ['You have unsaved changes.', 'Changes have not been saved', 'Discard your edits?', 'Save your changes before closing']) {
    const decision = dismissalDecision(inDialog(), text);
    assert.equal(decision.dismiss, false, text);
    assert.match(decision.reason, /person decides|unsaved/);
  }
});

test('a confirmation dialog is left to the person, even when its button says Done', () => {
  for (const text of ['Delete this photo permanently?', 'Are you sure you want to publish this card?', 'This will publish the card. This cannot be undone.']) {
    const decision = dismissalDecision(inDialog(), text);
    assert.equal(decision.dismiss, false, text);
    assert.match(decision.reason, /confirm/);
  }
  assert.equal(dismissalDecision(inDialog(), 'Edit the gallery photos for this card.').dismiss, true);
});

test('when a dialog offers several dismiss buttons, the closing one that is least risky is preferred', () => {
  const labels = ['Skip', 'Not now', 'Done', 'Close', 'Got it'];
  assert.deepEqual([...labels].sort((a, b) => dismissRank(a) - dismissRank(b)), ['Close', 'Done', 'Not now', 'Got it', 'Skip']);
  assert.equal(dismissRank('Cancel'), 7);
});
