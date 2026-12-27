// Upload and download routes over HTTP, including legacy JSON/base64 and the raw-bytes route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { createBrowserService } from '../../src/app/create-app.mjs';
import { loadConfig } from '../../src/config/index.mjs';
import { createMemoryRegistry, createFakeProvider, createActionPort, fetcherFromFetch } from '../helpers/fakes.mjs';

const PIN = 'https://abcdefgh.supabase.co';
const ORIGIN = 'https://app.example';
const TOKENS = { 'tok-a': 'user-a', 'tok-b': 'user-b' };
const b64 = (s) => Buffer.from(s).toString('base64');

function makeFetch({ archiveBytes = Buffer.from('ZIPDATA'), archiveStatus = 200 } = {}) {
  return async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith(PIN)) {
      const token = init.headers.authorization.replace('Bearer ', '');
      return TOKENS[token] ? Response.json({ id: TOKENS[token] }) : new Response('{}', { status: 401 });
    }
    if (u.startsWith('https://files.example/')) {
      return new Response(archiveBytes, { status: archiveStatus, headers: { 'content-length': String(archiveBytes.length) } });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
}

function call(port, { method = 'GET', path, token = 'tok-a', body }) {
  return new Promise((resolve, reject) => {
    const headers = { origin: ORIGIN, 'x-supabase-project': PIN, 'x-supabase-anon-key': 'anon', authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(raw.toString('utf8')); } catch { /* binary or empty */ }
        resolve({ status: res.statusCode, headers: res.headers, body: json, raw });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

async function setup({ provider = createFakeProvider(), browser = createActionPort({ fileInputs: 1 }), fetchOpts, env = {} } = {}) {
  const config = loadConfig({ BROWSER_SUPABASE_URL: PIN, HYPERBROWSER_API_KEY: 'k', BROWSER_WORKSPACE_ORIGINS: ORIGIN, ...env });
  const server = createBrowserService({
    config, fetchImpl: makeFetch(fetchOpts), downloadFetcher: fetcherFromFetch(makeFetch(fetchOpts)), provider, registry: createMemoryRegistry(), browser,
    logger: { info() {}, warn() {}, error() {} },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const started = await call(port, { method: 'POST', path: '/api/browser/sessions' });
  return { server, port, provider, browser, id: started.body.sessionId, close: () => new Promise((r) => server.close(r)) };
}

const upload = (ctx, body, token = 'tok-a') => call(ctx.port, { method: 'POST', path: `/api/browser/sessions/${ctx.id}/upload`, body, token });

test('a valid upload is sent to the provider and attached to the file input, with the page returned', async () => {
  const ctx = await setup();
  try {
    const r = await upload(ctx, { name: 'notes.txt', mimeType: 'text/plain', inputIndex: 0, base64: b64('hello') });
    assert.equal(r.status, 200);
    assert.equal(r.body.fileName, 'notes.txt');
    assert.ok(r.body.page);
    assert.ok(ctx.provider.calls.some(([k]) => k === 'upload'));
    assert.deepEqual(ctx.browser.ops.filter(([op]) => op === 'attachFile'), [['attachFile', 0, '/tmp/uploads/x']]);
  } finally { await ctx.close(); }
});

test('an upload with an unsupported type is 400 and never reaches the provider', async () => {
  const ctx = await setup();
  try {
    const r = await upload(ctx, { name: 'run.exe', inputIndex: 0, base64: b64('x') });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'INVALID_REQUEST');
    assert.equal(ctx.provider.calls.some(([k]) => k === 'upload'), false);
  } finally { await ctx.close(); }
});

test('an upload to a file input that is no longer on the page is a 409 and is not sent', async () => {
  const ctx = await setup({ browser: createActionPort({ fileInputs: 0 }) });
  try {
    const r = await upload(ctx, { name: 'a.txt', inputIndex: 0, base64: b64('a') });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'SESSION_STATE_CONFLICT');
    assert.equal(ctx.provider.calls.some(([k]) => k === 'upload'), false);
  } finally { await ctx.close(); }
});

test('a provider upload failure is a 502 and nothing is attached', async () => {
  const provider = createFakeProvider();
  provider.uploadFail = true;
  const ctx = await setup({ provider });
  try {
    const r = await upload(ctx, { name: 'a.txt', inputIndex: 0, base64: b64('a') });
    assert.equal(r.status, 502);
    assert.equal(r.body.code, 'UPSTREAM_UNAVAILABLE');
    assert.equal(ctx.browser.ops.some(([op]) => op === 'attachFile'), false);
  } finally { await ctx.close(); }
});

test('user B cannot upload into user A\'s session', async () => {
  const ctx = await setup();
  try {
    const r = await upload(ctx, { name: 'a.txt', inputIndex: 0, base64: b64('a') }, 'tok-b');
    assert.equal(r.status, 404);
    assert.equal(ctx.provider.calls.some(([k]) => k === 'upload'), false);
  } finally { await ctx.close(); }
});

test('downloads: a pending archive lists nothing; a completed one lists the archive with the existing shape', async () => {
  const ctx = await setup();
  try {
    const pending = await call(ctx.port, { path: `/api/browser/sessions/${ctx.id}/downloads` });
    assert.deepEqual(pending.body, { status: 'pending', downloads: [] });
    ctx.provider.downloads = { status: 'completed', downloadsUrl: 'https://files.example/archive.zip' };
    const done = await call(ctx.port, { path: `/api/browser/sessions/${ctx.id}/downloads` });
    assert.equal(done.body.status, 'completed');
    // The fake archive is 'ZIPDATA' (7 bytes) and declares that length, so the measured size is 7.
    assert.deepEqual(done.body.downloads[0], { id: 'downloads-zip', filename: 'hyperbrowser-downloads.zip', mimeType: 'application/zip', size: 7, tooLarge: false });
  } finally { await ctx.close(); }
});

test('the legacy download keeps its JSON/base64 shape and round-trips the bytes', async () => {
  const ctx = await setup();
  try {
    ctx.provider.downloads = { status: 'completed', downloadsUrl: 'https://files.example/archive.zip' };
    const r = await call(ctx.port, { path: `/api/browser/sessions/${ctx.id}/downloads/downloads-zip` });
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body).sort(), ['base64', 'filename', 'mimeType']);
    assert.equal(Buffer.from(r.body.base64, 'base64').toString(), 'ZIPDATA');
  } finally { await ctx.close(); }
});

test('the raw-bytes route returns the archive with a zip content type and the same bytes', async () => {
  const ctx = await setup();
  try {
    ctx.provider.downloads = { status: 'completed', downloadsUrl: 'https://files.example/archive.zip' };
    const r = await call(ctx.port, { path: `/api/browser/sessions/${ctx.id}/downloads/downloads-zip/content` });
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'application/zip');
    assert.equal(r.raw.toString(), 'ZIPDATA');
  } finally { await ctx.close(); }
});

test('an archive over the download limit is refused with 413 while reading, not returned', async () => {
  const ctx = await setup({ fetchOpts: { archiveBytes: Buffer.alloc(200) }, env: { BROWSER_MAX_DOWNLOAD_BYTES: '100' } });
  try {
    ctx.provider.downloads = { status: 'completed', downloadsUrl: 'https://files.example/archive.zip' };
    const r = await call(ctx.port, { path: `/api/browser/sessions/${ctx.id}/downloads/downloads-zip` });
    assert.equal(r.status, 413);
    assert.equal(r.body.code, 'TRANSFER_TOO_LARGE');
  } finally { await ctx.close(); }
});

test('a non-https provider download link is refused as UPSTREAM_UNAVAILABLE, not fetched', async () => {
  const ctx = await setup();
  try {
    ctx.provider.downloads = { status: 'completed', downloadsUrl: 'http://files.example/archive.zip' };
    const r = await call(ctx.port, { path: `/api/browser/sessions/${ctx.id}/downloads/downloads-zip` });
    assert.equal(r.status, 502);
    assert.equal(r.body.code, 'UPSTREAM_UNAVAILABLE');
  } finally { await ctx.close(); }
});

test('an archive that is not ready is a 409 with a retryable message; an unknown download id is 404', async () => {
  const ctx = await setup();
  try {
    const notReady = await call(ctx.port, { path: `/api/browser/sessions/${ctx.id}/downloads/downloads-zip` });
    assert.equal(notReady.status, 409);
    const unknown = await call(ctx.port, { path: `/api/browser/sessions/${ctx.id}/downloads/other-file` });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, 'NOT_FOUND');
  } finally { await ctx.close(); }
});

test('user B cannot list or fetch user A\'s downloads, and the provider is not asked', async () => {
  const ctx = await setup();
  try {
    ctx.provider.downloads = { status: 'completed', downloadsUrl: 'https://files.example/archive.zip' };
    const before = ctx.provider.calls.length;
    const list = await call(ctx.port, { path: `/api/browser/sessions/${ctx.id}/downloads`, token: 'tok-b' });
    const legacy = await call(ctx.port, { path: `/api/browser/sessions/${ctx.id}/downloads/downloads-zip`, token: 'tok-b' });
    const raw = await call(ctx.port, { path: `/api/browser/sessions/${ctx.id}/downloads/downloads-zip/content`, token: 'tok-b' });
    assert.equal(list.status, 404);
    assert.equal(legacy.status, 404);
    assert.equal(raw.status, 404);
    assert.equal(ctx.provider.calls.length, before);
  } finally { await ctx.close(); }
});
