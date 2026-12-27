// The download list reports only a measured size. Each case below is one way the upstream can answer the
// one-byte probe; the expected value is what the contract allows, written here, not read from the code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createTransferService } from '../../src/transfers/service.mjs';

const MAX = 25 * 1024 * 1024;

function listerWith(probe) {
  const probes = [];
  const fetcher = {
    async get(url, opts) {
      probes.push({ url, opts });
      if (probe instanceof Error) throw probe;
      const body = new Readable({ read() {} });
      body.destroyed_by_test = false;
      probe.bodyRef = body;
      return { status: probe.status, headers: probe.headers ?? {}, body, finalUrl: url };
    },
  };
  const service = createTransferService({
    provider: { downloadsStatus: async () => ({ status: 'completed', downloadsUrl: 'https://files.example.com/archive.zip' }) },
    browser: {},
    sessions: { ownedLocal: async () => ({}) },
    limits: { maxDownloadBytes: MAX, maxUploadBytes: MAX },
    fetcher,
  });
  return { list: () => service.listDownloads({ userId: 'user-a' }, 'sess-1'), probes, probe };
}

test('a 206 Content-Range total is the measured size; within the limit, tooLarge is false', async () => {
  const ctx = listerWith({ status: 206, headers: { 'content-range': 'bytes 0-0/1234' } });
  const { body } = await ctx.list();
  assert.deepEqual(body.downloads[0], { id: 'downloads-zip', filename: 'hyperbrowser-downloads.zip', mimeType: 'application/zip', size: 1234, tooLarge: false });
  assert.equal(ctx.probes[0].opts.headers.range, 'bytes=0-0', 'the probe asks for one byte only');
});

test('a total above 25 MB is reported as tooLarge true with the real size', async () => {
  const total = MAX + 1;
  const { body } = await listerWith({ status: 206, headers: { 'content-range': `bytes 0-0/${total}` } }).list();
  assert.equal(body.downloads[0].size, total);
  assert.equal(body.downloads[0].tooLarge, true);
});

test('a server that ignores Range and sends Content-Length gives that length, and the body is discarded unread', async () => {
  const ctx = listerWith({ status: 200, headers: { 'content-length': '4321' } });
  const { body } = await ctx.list();
  assert.equal(body.downloads[0].size, 4321);
  assert.equal(body.downloads[0].tooLarge, false);
  await new Promise((r) => setImmediate(r));
  assert.equal(ctx.probe.bodyRef.destroyed, true, 'the probe body is destroyed, never read');
});

test('no usable length: size and tooLarge are null, never 0 or false', async () => {
  for (const headers of [{}, { 'content-range': 'bytes */*' }, { 'content-length': '' }, { 'content-length': 'abc' }]) {
    const { body } = await listerWith({ status: 200, headers }).list();
    assert.equal(body.downloads[0].size, null, JSON.stringify(headers));
    assert.equal(body.downloads[0].tooLarge, null, JSON.stringify(headers));
  }
});

test('a failed or refused probe is unknown (null), and the list still answers', async () => {
  const { body } = await listerWith(Object.assign(new Error('refused'), { name: 'UnsafeDestinationError' })).list();
  assert.equal(body.downloads[0].size, null);
  assert.equal(body.downloads[0].tooLarge, null);
});

test('an upstream error status is unknown, not zero', async () => {
  const { body } = await listerWith({ status: 503, headers: {} }).list();
  assert.equal(body.downloads[0].size, null);
});
