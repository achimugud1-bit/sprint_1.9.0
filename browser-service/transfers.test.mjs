import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeWorkspaceUpload, MAX_BROWSER_TRANSFER_BYTES } from './transfers.mjs';

const encoded = Buffer.from('sample image bytes').toString('base64');

test('workspace upload validates type, name, input target, and decoded size', () => {
  const file = decodeWorkspaceUpload({ name: 'my photo.png', mimeType: 'image/png', base64: encoded, inputIndex: 0 });
  assert.equal(file.name, 'my photo.png');
  assert.equal(file.mimeType, 'image/png');
  assert.equal(file.bytes.toString(), 'sample image bytes');
  assert.throws(() => decodeWorkspaceUpload({ name: '../../secrets.txt', mimeType: 'text/plain', base64: encoded, inputIndex: 0 }), /valid name/);
  assert.throws(() => decodeWorkspaceUpload({ name: 'archive.zip', mimeType: 'application/zip', base64: encoded, inputIndex: 0 }), /not supported/);
  assert.throws(() => decodeWorkspaceUpload({ name: 'file.pdf', mimeType: 'application/pdf', base64: 'not-base64!', inputIndex: 0 }), /invalid/);
  assert.throws(() => decodeWorkspaceUpload({ name: 'file.pdf', mimeType: 'application/pdf', base64: encoded, inputIndex: -1 }), /file input/);
  const tooLarge = Buffer.alloc(MAX_BROWSER_TRANSFER_BYTES + 1).toString('base64');
  assert.throws(() => decodeWorkspaceUpload({ name: 'large.pdf', mimeType: 'application/pdf', base64: tooLarge, inputIndex: 0 }), /25 MB/);
});
