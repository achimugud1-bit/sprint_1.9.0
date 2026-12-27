// Raw download route: real HTTP server, real streams. Covers streaming, backpressure, limits,
// disconnects, upstream failures, timeouts, ownership, and the legacy JSON route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { Readable } from 'node:stream';
import { createBrowserService } from '../../src/app/create-app.mjs';
import { loadConfig } from '../../src/config/index.mjs';
import { createSafeFetcher } from '../../src/net/safe-fetch.mjs';
import { createMemoryRegistry, createFakeProvider, createActionPort } from '../helpers/fakes.mjs';

const PIN = 'https://abcdefgh.supabase.co';
const ORIGIN = 'https://app.example';
const TOKENS = { 'tok-a': 'user-a', 'tok-b': 'user-b' };
const MB = 1024 * 1024;
const ARCHIVE = '/api/browser/sessions/SESSION/downloads/downloads-zip/content';

const authFetch = async (url, init = {}) => {
  const token = init.headers.authorization.replace('Bearer ', '');
  return TOKENS[token] ? Response.json({ id: TOKENS[token] }) : new Response('{}', { status: 401 });
};

/** Downloader double: returns whatever `makeBody` produces, and records every call. */
function scriptedFetcher({ status = 200, headers = {}, makeBody, onGet } = {}) {
  const calls = [];
  return {
    calls,
    async get(url, opts) {
      calls.push({ url, headers: opts?.headers });
      if (onGet) await onGet(url, opts);
      return { status, headers, body: makeBody(), finalUrl: url };
    },
  };
}

/** Produces `totalBytes` in chunks, counting how many chunks were actually pulled from it. */
function countingSource(totalBytes, chunkSize = 64 * 1024) {
  const state = { pulled: 0, destroyed: false };
  const chunk = Buffer.alloc(chunkSize, 0x41);
  const source = new Readable({
    read() {
      if (state.pulled * chunkSize >= totalBytes) return this.push(null);
      state.pulled += 1;
      this.push(chunk);
    },
  });
  source.on('close', () => { state.destroyed = true; });
  return { source, state };
}

async function setup({ fetcher, provider = createFakeProvider(), downloadOptions, env = {} } = {}) {
  provider.downloads = { status: 'completed', downloadsUrl: 'https://files.example/archive.zip' };
  const config = loadConfig({ BROWSER_SUPABASE_URL: PIN, HYPERBROWSER_API_KEY: 'k', BROWSER_WORKSPACE_ORIGINS: ORIGIN, BROWSER_MAX_DOWNLOAD_BYTES: String(25 * MB), ...env });
  const server = createBrowserService({
    config, fetchImpl: authFetch, provider, registry: createMemoryRegistry(), browser: createActionPort(),
    downloadFetcher: fetcher, downloadOptions, logger: { info() {}, warn() {}, error() {} },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const started = await call(port, { method: 'POST', path: '/api/browser/sessions', token: 'tok-a' });
  const id = started.body.sessionId;
  return { server, port, provider, id, archive: ARCHIVE.replace('SESSION', id), close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

/** Buffered request: collects the whole response. */
function call(port, { method = 'GET', path, token = 'tok-a', body }) {
  return new Promise((resolve, reject) => {
    const headers = { origin: ORIGIN, 'x-supabase-project': PIN, 'x-supabase-anon-key': 'anon', authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(raw.toString('utf8')); } catch { /* binary */ }
        resolve({ status: res.statusCode, headers: res.headers, body: json, raw, complete: true });
      });
      res.on('error', (e) => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks), complete: false, error: e }));
      res.on('aborted', () => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks), complete: false, aborted: true }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

const until = async (fn, ms = 2000) => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
};

test('success: streams the exact bytes with safe headers and the declared length', async () => {
  const payload = Buffer.from('PK\u0003\u0004 archive-bytes');
  const fetcher = scriptedFetcher({ headers: { 'content-length': String(payload.length) }, makeBody: () => Readable.from([payload.subarray(0, 5), payload.subarray(5)]) });
  const ctx = await setup({ fetcher });
  try {
    const res = await call(ctx.port, { path: ctx.archive });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/zip');
    assert.equal(res.headers['content-length'], String(payload.length));
    assert.match(res.headers['content-disposition'], /^attachment; filename="hyperbrowser-downloads\.zip"$/);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.ok(res.raw.equals(payload), 'bytes match exactly');
    assert.equal(fetcher.calls[0].headers['accept-encoding'], 'identity');
  } finally { await ctx.close(); }
});

test('backpressure: a paused client stops the upstream from being read ahead', async () => {
  const total = 100 * MB; // 1600 chunks of 64 KB, well past the 25 MB contract limit
  const { source, state } = countingSource(total);
  const fetcher = scriptedFetcher({ makeBody: () => source });
  const ctx = await setup({ fetcher });
  try {
    const samples = await new Promise((resolve, reject) => {
      const took = [];
      const req = httpRequest({ host: '127.0.0.1', port: ctx.port, path: ctx.archive, headers: { origin: ORIGIN, 'x-supabase-project': PIN, 'x-supabase-anon-key': 'anon', authorization: 'Bearer tok-a' } }, (res) => {
        res.once('data', () => {
          res.pause(); // the client stops reading
          setTimeout(() => {
            took.push(state.pulled);
            setTimeout(() => { took.push(state.pulled); req.destroy(); resolve(took); }, 400);
          }, 400);
        });
      });
      req.on('error', () => {});
      req.end();
      setTimeout(() => reject(new Error('no first chunk')), 5000).unref();
    });
    const [early, late] = samples;
    // While paused, the upstream is not read further: the count does not grow between the two samples.
    assert.equal(late, early, `read-ahead while paused: ${early} -> ${late}`);
    // And it is bounded by socket and stream buffers, far from the whole archive.
    assert.ok(late < 400, `pulled ${late} of 1600 chunks while the client was paused`);
  } finally { await ctx.close(); }
});
test('oversized, declared: refused with 413 JSON before any byte is streamed', async () => {
  const fetcher = scriptedFetcher({ headers: { 'content-length': String(30 * MB) }, makeBody: () => Readable.from([Buffer.alloc(10)]) });
  const ctx = await setup({ fetcher });
  try {
    const res = await call(ctx.port, { path: ctx.archive });
    assert.equal(res.status, 413);
    assert.equal(res.body.code, 'TRANSFER_TOO_LARGE');
    assert.equal(res.body.retryable, false);
    assert.match(res.headers['content-type'], /application\/json/);
  } finally { await ctx.close(); }
});

test('oversized, undeclared: the stream is cut off at the limit and the client never sees a complete success', async () => {
  const total = 40 * MB;
  const { source } = countingSource(total);
  const fetcher = scriptedFetcher({ makeBody: () => source });
  const ctx = await setup({ fetcher });
  try {
    const res = await call(ctx.port, { path: ctx.archive });
    assert.equal(res.status, 200, 'headers were already sent; the status cannot change now');
    assert.equal(res.complete, false, 'the response is not reported as complete');
    assert.ok(res.raw.length <= 25 * MB, `client received ${res.raw.length} bytes, above the limit`);
    assert.ok(res.raw.length < total);
    // The server is still healthy after the cut-off.
    const health = await call(ctx.port, { path: '/health' });
    assert.equal(health.status, 200);
  } finally { await ctx.close(); }
});

test('client disconnect: the upstream is destroyed and reading stops', async () => {
  const { source, state } = countingSource(100 * MB);
  const fetcher = scriptedFetcher({ makeBody: () => source });
  // Source is 100 MB, well past the 25 MB contract limit, so only the client leaving can stop it early.
  const ctx = await setup({ fetcher });
  try {
    await new Promise((resolve) => {
      const req = httpRequest({ host: '127.0.0.1', port: ctx.port, path: ctx.archive, headers: { origin: ORIGIN, 'x-supabase-project': PIN, 'x-supabase-anon-key': 'anon', authorization: 'Bearer tok-a' } }, (res) => {
        res.once('data', () => { req.destroy(); resolve(); });
      });
      req.on('error', () => {});
      req.end();
    });
    assert.ok(await until(() => state.destroyed), 'upstream was destroyed after the client left');
    const pulledAtClose = state.pulled;
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(state.pulled, pulledAtClose, 'no more chunks were read after the disconnect');
  } finally { await ctx.close(); }
});

test('upstream interruption mid-stream: the client sees a broken response, and the server stays up', async () => {
  const fetcher = scriptedFetcher({ makeBody: () => {
    let n = 0;
    return new Readable({ read() { n += 1; if (n === 1) this.push(Buffer.alloc(1024, 1)); else this.destroy(new Error('upstream reset')); } });
  } });
  const ctx = await setup({ fetcher });
  try {
    const res = await call(ctx.port, { path: ctx.archive });
    assert.equal(res.status, 200);
    assert.equal(res.complete, false);
    assert.equal((await call(ctx.port, { path: '/health' })).status, 200);
  } finally { await ctx.close(); }
});

test('upstream stall: the total stream deadline ends the transfer and releases the upstream', async () => {
  let stalled;
  const fetcher = scriptedFetcher({ makeBody: () => { stalled = new Readable({ read() {} }); return stalled; } });
  const ctx = await setup({ fetcher, downloadOptions: { streamDeadlineMs: 200 } });
  try {
    const started = Date.now();
    // No byte was ever produced, so the connection is closed before a response is complete.
    // The client must see a failure, never a finished response.
    const outcome = await call(ctx.port, { path: ctx.archive }).then((r) => r, (e) => ({ error: e }));
    assert.ok(outcome.error || outcome.complete === false, 'the client must not see a complete response');
    assert.ok(Date.now() - started < 3000);
    assert.ok(await until(() => stalled.destroyed), 'the stalled upstream was released');
  } finally { await ctx.close(); }
});

test('upstream header timeout: a 504 JSON error before any byte is sent', async () => {
  const fetcher = { async get() { const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; } };
  const ctx = await setup({ fetcher });
  try {
    const res = await call(ctx.port, { path: ctx.archive });
    assert.equal(res.status, 504);
    assert.equal(res.body.code, 'UPSTREAM_TIMEOUT');
    assert.equal(res.body.retryable, true);
  } finally { await ctx.close(); }
});

test('upstream error status: 502 JSON, no body streamed', async () => {
  const fetcher = scriptedFetcher({ status: 500, makeBody: () => Readable.from([Buffer.from('nope')]) });
  const ctx = await setup({ fetcher });
  try {
    const res = await call(ctx.port, { path: ctx.archive });
    assert.equal(res.status, 502);
    assert.equal(res.body.code, 'UPSTREAM_UNAVAILABLE');
  } finally { await ctx.close(); }
});

test('archive not ready: 409 SESSION_STATE_CONFLICT and no download attempted', async () => {
  const fetcher = scriptedFetcher({ makeBody: () => Readable.from([]) });
  const provider = createFakeProvider();
  const ctx = await setup({ fetcher, provider });
  provider.downloads = { status: 'pending', downloadsUrl: null };
  try {
    const res = await call(ctx.port, { path: ctx.archive });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'SESSION_STATE_CONFLICT');
    assert.equal(fetcher.calls.length, 0);
  } finally { await ctx.close(); }
});

test('non-owned session: 404 SESSION_NOT_FOUND before any provider or download call', async () => {
  const fetcher = scriptedFetcher({ makeBody: () => Readable.from([Buffer.from('x')]) });
  const ctx = await setup({ fetcher });
  try {
    const res = await call(ctx.port, { path: ctx.archive, token: 'tok-b' });
    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'SESSION_NOT_FOUND');
    assert.ok(!ctx.provider.calls.some((c) => c[0] === 'downloads'), 'provider was not asked for downloads');
    assert.equal(fetcher.calls.length, 0);
  } finally { await ctx.close(); }
});

test('unknown download id: 404 NOT_FOUND', async () => {
  const ctx = await setup({ fetcher: scriptedFetcher({ makeBody: () => Readable.from([]) }) });
  try {
    const res = await call(ctx.port, { path: ctx.archive.replace('downloads-zip', 'other-file') });
    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'NOT_FOUND');
  } finally { await ctx.close(); }
});

test('legacy JSON/base64 route still returns the old shape, and is bounded while reading', async () => {
  const bytes = Buffer.from('legacy-zip');
  const ok = await setup({ fetcher: scriptedFetcher({ makeBody: () => Readable.from([bytes]) }) });
  try {
    const res = await call(ok.port, { path: ctx2(ok) });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body).sort(), ['base64', 'filename', 'mimeType']);
    assert.equal(Buffer.from(res.body.base64, 'base64').toString(), 'legacy-zip');
  } finally { await ok.close(); }
  const big = await setup({ fetcher: scriptedFetcher({ makeBody: () => countingSource(30 * MB).source }) });
  try {
    const res = await call(big.port, { path: ctx2(big) });
    assert.equal(res.status, 413);
    assert.equal(res.body.code, 'TRANSFER_TOO_LARGE');
  } finally { await big.close(); }
});

function ctx2(ctx) { return ctx.archive.replace('/content', ''); }

test('real fetcher: a download link resolving to a private address is refused, and nothing is connected', async () => {
  let connected = 0;
  const fetcher = createSafeFetcher({
    resolve: async () => [{ address: '10.20.30.40', family: 4 }],
    transport: async () => { connected += 1; throw new Error('must not connect'); },
  });
  const ctx = await setup({ fetcher });
  try {
    const res = await call(ctx.port, { path: ctx.archive });
    assert.equal(res.status, 502);
    assert.equal(res.body.code, 'UPSTREAM_UNAVAILABLE');
    assert.equal(connected, 0);
    assert.ok(!res.body.error.includes('10.20.30.40'), 'the private address is not echoed back');
  } finally { await ctx.close(); }
});
