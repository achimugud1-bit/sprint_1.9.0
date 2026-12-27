import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeWorkspaceUpload, assertDownloadUrl, readBounded, MAX_TRANSFER_BYTES } from '../../src/transfers/transfers.mjs';

const b64 = (s) => Buffer.from(s).toString('base64');
const good = { name: 'notes.txt', mimeType: 'text/plain', inputIndex: 0, base64: b64('hello') };

test('a valid upload decodes to bytes with a sanitized name', () => {
  const u = decodeWorkspaceUpload({ ...good, name: 'a:b?.txt' });
  assert.equal(u.name, 'a_b_.txt');
  assert.equal(u.bytes.toString(), 'hello');
  assert.equal(u.mimeType, 'text/plain');
});

test('path-like names, control characters and unsupported types are rejected as INVALID_REQUEST', () => {
  for (const name of ['../x.txt', 'dir/x.txt', 'x\u0007.txt', 'evil.exe', '..']) {
    assert.throws(() => decodeWorkspaceUpload({ ...good, name }), (e) => e.code === 'INVALID_REQUEST', name);
  }
});

test('malformed base64 and bad input indexes are rejected', () => {
  assert.throws(() => decodeWorkspaceUpload({ ...good, base64: 'not base64!!' }), (e) => e.code === 'INVALID_REQUEST');
  assert.throws(() => decodeWorkspaceUpload({ ...good, inputIndex: 999 }), (e) => e.code === 'INVALID_REQUEST');
});

test('an oversized upload is 413 TRANSFER_TOO_LARGE, checked before decoding when possible', () => {
  const big = Buffer.alloc(MAX_TRANSFER_BYTES + 1).toString('base64');
  assert.throws(() => decodeWorkspaceUpload({ ...good, base64: big }), (e) => e.code === 'TRANSFER_TOO_LARGE' && e.status === 413);
  assert.throws(() => decodeWorkspaceUpload({ ...good, base64: b64('abcdef') }, { maxBytes: 3 }), (e) => e.code === 'TRANSFER_TOO_LARGE');
});

test('download URLs must be https with no credentials', () => {
  assert.equal(assertDownloadUrl('https://files.example.com/a.zip'), 'https://files.example.com/a.zip');
  for (const bad of ['http://files.example.com/a', 'file:///etc/passwd', 'https://u:p@x.example/a', 'javascript:1', 'not a url']) {
    assert.throws(() => assertDownloadUrl(bad), (e) => e.code === 'UPSTREAM_UNAVAILABLE', bad);
  }
});

function streamOf(chunks) {
  let i = 0;
  let cancelled = false;
  const body = {
    getReader() {
      return {
        async read() { return i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }; },
        async cancel() { cancelled = true; },
      };
    },
  };
  return { body, get cancelled() { return cancelled; }, pulled: () => i };
}

test('readBounded returns the full body under the limit', async () => {
  const s = streamOf([Buffer.from('ab'), Buffer.from('cd')]);
  const out = await readBounded({ headers: new Headers(), body: s.body }, 10);
  assert.equal(out.toString(), 'abcd');
});

test('readBounded stops reading once the limit is crossed, without buffering the rest', async () => {
  const s = streamOf([Buffer.alloc(6), Buffer.alloc(6), Buffer.alloc(6), Buffer.alloc(6)]);
  await assert.rejects(readBounded({ headers: new Headers(), body: s.body }, 10), (e) => e.code === 'TRANSFER_TOO_LARGE');
  assert.equal(s.cancelled, true);
  assert.equal(s.pulled(), 2);
});

test('readBounded refuses a declared content-length over the limit before reading', async () => {
  const s = streamOf([Buffer.from('x')]);
  await assert.rejects(readBounded({ headers: new Headers({ 'content-length': '999' }), body: s.body }, 10), (e) => e.code === 'TRANSFER_TOO_LARGE');
  assert.equal(s.pulled(), 0);
});
