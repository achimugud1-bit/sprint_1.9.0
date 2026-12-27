import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { createBrowserService } from '../../src/app/create-app.mjs';
import { loadConfig } from '../../src/config/index.mjs';

const PIN = 'https://abcdefgh.supabase.co';
const ORIGIN = 'https://app.sprintcommand.example';
const GOOD_ENV = {
  BROWSER_SUPABASE_URL: PIN,
  HYPERBROWSER_API_KEY: 'hb_test_key',
  BROWSER_WORKSPACE_ORIGINS: ORIGIN,
};

/** Fake Supabase: a token of 'good-token' maps to user 'user-a'; 'user-b-token' maps to 'user-b'. */
function fakeSupabase(calls, mode = 'normal') {
  return async (url, init) => {
    calls.push({ url, headers: init.headers });
    if (mode === 'timeout') throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    if (mode === 'down') throw new Error('ECONNREFUSED');
    if (mode === 'server-error') return new Response('x', { status: 500 });
    const token = init.headers.authorization.replace('Bearer ', '');
    if (token === 'good-token') return Response.json({ id: 'user-a' });
    if (token === 'user-b-token') return Response.json({ id: 'user-b' });
    return new Response('{}', { status: 401 });
  };
}

function call(port, { method = 'GET', path, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, body: json, raw: data });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

const authHeaders = (token = 'good-token', project = PIN) => ({
  origin: ORIGIN,
  authorization: `Bearer ${token}`,
  'x-supabase-project': project,
  'x-supabase-anon-key': 'anon-public-key',
  'content-type': 'application/json',
});

async function start({ env = GOOD_ENV, handlers = {}, mode = 'normal', calls = [] } = {}) {
  const config = loadConfig(env);
  const server = createBrowserService({
    config,
    handlers,
    fetchImpl: fakeSupabase(calls, mode),
    logger: { info() {}, warn() {}, error() {} },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port, calls };
}

let svc;
before(async () => {
  svc = await start({
    handlers: {
      getSession: async (ctx) => ({ body: { sessionId: ctx.params.sessionId, userId: ctx.identity.userId } }),
      stopSession: async () => ({ body: { ok: true } }),
      createSession: async () => ({ status: 201, body: { sessionId: 's1', liveViewUrl: 'x', page: {} } }),
    },
  });
});
after(() => svc.server.close());

test('/health is reachable without an Origin or auth, as before', async () => {
  const r = await call(svc.port, { path: '/health' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true });
});

test('API routes refuse an origin that is not allowed, with the origin code', async () => {
  const r = await call(svc.port, { path: '/api/browser/sessions/s1', headers: { ...authHeaders(), origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'ORIGIN_NOT_ALLOWED');
  assert.equal(typeof r.body.error, 'string');
});

test('API routes refuse a request with no Origin header', async () => {
  const { origin, ...noOrigin } = authHeaders();
  const r = await call(svc.port, { path: '/api/browser/sessions/s1', headers: noOrigin });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'ORIGIN_NOT_ALLOWED');
});

test('OPTIONS from a disallowed origin is 403, from an allowed one is 204 with CORS headers', async () => {
  const bad = await call(svc.port, { method: 'OPTIONS', path: '/api/browser/sessions', headers: { origin: 'https://evil.example' } });
  assert.equal(bad.status, 403);
  const good = await call(svc.port, { method: 'OPTIONS', path: '/api/browser/sessions', headers: { origin: ORIGIN } });
  assert.equal(good.status, 204);
  assert.equal(good.headers['access-control-allow-origin'], ORIGIN);
  assert.equal(good.headers['access-control-allow-origin'] === '*', false);
});

test('a foreign Supabase project is PROJECT_NOT_SUPPORTED and never reaches auth', async () => {
  const calls = [];
  const s = await start({ calls });
  const r = await call(s.port, { path: '/api/browser/sessions/s1', headers: authHeaders('good-token', 'https://other.supabase.co') });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'PROJECT_NOT_SUPPORTED');
  assert.equal(calls.length, 0);
  await new Promise((resolve) => s.server.close(resolve));
});

test('a missing or malformed project header is 401 AUTH_REQUIRED and never reaches auth', async () => {
  const calls = [];
  const s = await start({ calls });
  const { 'x-supabase-project': _drop, ...noProject } = authHeaders();
  const missing = await call(s.port, { path: '/api/browser/sessions/s1', headers: noProject });
  assert.equal(missing.status, 401);
  assert.equal(missing.body.code, 'AUTH_REQUIRED');
  const malformed = await call(s.port, { path: '/api/browser/sessions/s1', headers: authHeaders('good-token', 'http://abcdefgh.supabase.co') });
  assert.equal(malformed.status, 401);
  assert.equal(malformed.body.code, 'AUTH_REQUIRED');
  assert.equal(calls.length, 0);
  await new Promise((resolve) => s.server.close(resolve));
});

test('an invalid token is 401 AUTH_REQUIRED', async () => {
  const r = await call(svc.port, { path: '/api/browser/sessions/s1', headers: authHeaders('forged') });
  assert.equal(r.status, 401);
  assert.equal(r.body.code, 'AUTH_REQUIRED');
});

test('a valid user reaches the handler with a server-verified identity', async () => {
  const r = await call(svc.port, { path: '/api/browser/sessions/abc_123', headers: authHeaders('good-token') });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { sessionId: 'abc_123', userId: 'user-a' });
});

test('auth upstream failures map to 502, timeouts to 504, never 400', async () => {
  const down = await start({ mode: 'down' });
  const r1 = await call(down.port, { path: '/api/browser/sessions/s1', headers: authHeaders() });
  assert.equal(r1.status, 502);
  assert.equal(r1.body.code, 'UPSTREAM_UNAVAILABLE');
  assert.equal(r1.body.retryable, true);
  await new Promise((resolve) => down.server.close(resolve));

  const slow = await start({ mode: 'timeout' });
  const r2 = await call(slow.port, { path: '/api/browser/sessions/s1', headers: authHeaders() });
  assert.equal(r2.status, 504);
  assert.equal(r2.body.code, 'UPSTREAM_TIMEOUT');
  await new Promise((resolve) => slow.server.close(resolve));

  const broken = await start({ mode: 'server-error' });
  const r3 = await call(broken.port, { path: '/api/browser/sessions/s1', headers: authHeaders() });
  assert.equal(r3.status, 502);
  await new Promise((resolve) => broken.server.close(resolve));
});

test('a missing pin returns 503 SERVICE_MISCONFIGURED, and /health/ready reports it', async () => {
  const s = await start({ env: { HYPERBROWSER_API_KEY: 'k', BROWSER_WORKSPACE_ORIGINS: ORIGIN } });
  const api = await call(s.port, { path: '/api/browser/sessions/s1', headers: authHeaders() });
  assert.equal(api.status, 503);
  assert.equal(api.body.code, 'SERVICE_MISCONFIGURED');
  const ready = await call(s.port, { path: '/health/ready' });
  assert.equal(ready.status, 503);
  const live = await call(s.port, { path: '/health' });
  assert.equal(live.status, 200);
  await new Promise((resolve) => s.server.close(resolve));
});

test('/health/ready is 200 when configuration is complete', async () => {
  const r = await call(svc.port, { path: '/health/ready' });
  assert.equal(r.status, 200);
});

test('unknown paths are 404 NOT_FOUND and wrong methods are 405', async () => {
  const nf = await call(svc.port, { path: '/api/nope', headers: authHeaders() });
  assert.equal(nf.status, 404);
  assert.equal(nf.body.code, 'NOT_FOUND');
  const mm = await call(svc.port, { method: 'PUT', path: '/api/browser/sessions/s1', headers: authHeaders() });
  assert.equal(mm.status, 405);
  assert.equal(mm.body.code, 'METHOD_NOT_ALLOWED');
});

test('a route without a handler is a stable 503, not a fake success', async () => {
  const s = await start({ handlers: { listDownloads: undefined } });
  const r = await call(s.port, { method: 'GET', path: '/api/browser/sessions/s1/downloads', headers: authHeaders() });
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'SERVICE_UNAVAILABLE');
  assert.equal(r.body.retryable, true);
  assert.equal(typeof r.body.error, 'string');
  await new Promise((resolve) => s.server.close(resolve));
});

test('invalid JSON is 400 INVALID_REQUEST and an oversized body is 413 TRANSFER_TOO_LARGE', async () => {
  const bad = await call(svc.port, { method: 'POST', path: '/api/browser/sessions', headers: authHeaders(), body: '{not json' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'INVALID_REQUEST');
  const huge = await call(svc.port, { method: 'POST', path: '/api/browser/sessions', headers: authHeaders(), body: JSON.stringify({ text: 'x'.repeat(20000) }) });
  assert.equal(huge.status, 413);
  assert.equal(huge.body.code, 'TRANSFER_TOO_LARGE');
});

test('a thrown unknown error is a 500 INTERNAL_ERROR that leaks no message', async () => {
  const s = await start({ handlers: { getSession: async () => { throw new Error('secret db detail hunter2'); } } });
  const r = await call(s.port, { path: '/api/browser/sessions/s1', headers: authHeaders() });
  assert.equal(r.status, 500);
  assert.equal(r.body.code, 'INTERNAL_ERROR');
  assert.equal(r.raw.includes('hunter2'), false);
  await new Promise((resolve) => s.server.close(resolve));
});

test('request ids: a safe caller id is echoed, an unsafe one is replaced', async () => {
  const echoed = await call(svc.port, { path: '/api/browser/sessions/s1', headers: { ...authHeaders(), 'x-request-id': 'trace-42' } });
  assert.equal(echoed.headers['x-request-id'], 'trace-42');
  assert.equal(echoed.body.requestId, undefined);
  const r = await call(svc.port, { path: '/api/nope', headers: authHeaders() });
  assert.match(r.headers['x-request-id'], /^[a-f0-9]{24}$/);
  assert.equal(r.body.requestId, r.headers['x-request-id']);
});

test('error bodies keep the legacy string `error` plus code, retryable and requestId', async () => {
  const r = await call(svc.port, { path: '/api/browser/sessions/s1', headers: { ...authHeaders(), origin: 'https://evil.example' } });
  assert.deepEqual(Object.keys(r.body).sort(), ['code', 'error', 'requestId', 'retryable']);
});
