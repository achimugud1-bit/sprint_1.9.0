import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserUrl, requiresHumanControl } from './policy.mjs';
import { workspaceFileError, WORKSPACE_FILE_LIMIT } from '../src/lib/workspaceFiles.ts';

test('browser navigation only accepts public HTTP(S) addresses', () => {
  assert.equal(browserUrl('https://example.com/path'), 'https://example.com/path');
  assert.equal(browserUrl('https://fcpaypal.example/path'), 'https://fcpaypal.example/path');
  for (const value of ['javascript:alert(1)', 'file:///etc/passwd', 'http://localhost', 'http://127.0.0.1',
    'http://10.0.0.4', 'http://192.168.1.1', 'http://[::ffff:127.0.0.1]', 'http://[fe80::1]',
    'https://user:pass@example.com']) {
    assert.throws(() => browserUrl(value), /not allowed/);
  }
  assert.throws(() => browserUrl('not a url'), /complete web address/);
});

test('passwords, uploads, submits, and consequential controls require the person', () => {
  for (const target of [
    { type: 'password' }, { type: 'file' }, { type: 'submit' }, { tag: 'input', label: 'Email address' },
    { tag: 'button', formId: 'payment' }, { label: 'Place order' }, { text: 'Send message' },
  ]) assert.equal(requiresHumanControl(target), true);
  assert.equal(requiresHumanControl({ tag: 'button', text: 'Search' }), false);
  assert.equal(requiresHumanControl({ tag: 'a', text: 'Next page' }), false);
});

test('workspace keeps only images and supported documents within the local size cap', () => {
  assert.equal(workspaceFileError({ name: 'photo.webp', type: 'image/webp', size: 10 }), null);
  assert.equal(workspaceFileError({ name: 'report.pdf', type: 'application/pdf', size: 10 }), null);
  assert.match(workspaceFileError({ name: 'archive.zip', type: 'application/zip', size: 10 }), /Choose an image/);
  assert.match(workspaceFileError({ name: 'large.pdf', type: 'application/pdf', size: WORKSPACE_FILE_LIMIT + 1 }), /25 MB/);
});

test('consequential controls ask the user first, while passwords and files stay with the user', async () => {
  // Rewritten for the token protocol: the client flag approved:true no longer proves anything.
  const { gateAction } = await import('./approval-gate.mjs');
  const { createApprovalStore } = await import('./approval-tokens.mjs');
  const store = createApprovalStore();
  const ctx = { store, userId: 'user-a', sessionId: 's1', action: 'click' };
  const publish = { tag: 'button', label: 'Publish', type: '' };
  const asked = gateAction({ ...ctx, target: publish });
  assert.equal(asked.needsApproval, true);
  assert.equal(asked.approvalLabel, 'Publish');
  assert.equal(gateAction({ ...ctx, target: publish, approved: true }).needsApproval, true, 'a client flag is not approval');
  assert.equal(gateAction({ ...ctx, target: { tag: 'input', label: 'Name', type: 'text' } }), null);
  assert.equal(gateAction({ ...ctx, action: 'type', target: { tag: 'input', label: 'Password', type: 'password' }, approved: true }).needsHuman, true);
  assert.equal(gateAction({ ...ctx, action: 'type', target: { tag: 'input', label: 'Upload', type: 'file' }, approved: true }).needsHuman, true);
});

test('an approved control must still be the one the person saw', async () => {
  // Rewritten for the token protocol: the token binds the control's identity, not a label the client repeats.
  const { gateAction } = await import('./approval-gate.mjs');
  const { createApprovalStore, fingerprintTarget } = await import('./approval-tokens.mjs');
  const store = createApprovalStore();
  const ctx = { store, userId: 'user-a', sessionId: 's1', action: 'click' };
  const publish = { tag: 'button', label: 'Publish', type: '', pathHash: 'path-a' };
  const { approvalToken } = gateAction({ ...ctx, target: publish });
  assert.equal(gateAction({ ...ctx, target: publish, approvalToken }), null);
  const { approvalToken: second } = gateAction({ ...ctx, target: publish });
  const moved = gateAction({ ...ctx, target: { tag: 'button', label: 'Delete', type: '', pathHash: 'path-a' }, approvalToken: second });
  assert.equal(moved.needsApproval, true);
  assert.equal(moved.approvalLabel, 'Delete');
  const relabelled = gateAction({ ...ctx, target: publish, text: 'Publish' });
  assert.equal(relabelled.approvalLabel, 'Publish', 'no doubled label');
  assert.equal(fingerprintTarget('click', publish), fingerprintTarget('click', { ...publish, label: '  publish ' }), 'same control, normalised label');
  assert.notEqual(fingerprintTarget('click', publish), fingerprintTarget('click', { ...publish, pathHash: 'path-b' }), 'moved control is a different target');
});
