// HTTP-level ownership: two signed-in users, one shared service, through the real router.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { createBrowserService } from '../../src/app/create-app.mjs';
import { loadConfig } from '../../src/config/index.mjs';
import { createMemoryRegistry, createFakeProvider, createFakeBrowser } from '../helpers/fakes.mjs';

const PIN = 'https://abcdefgh.supabase.co';
const ORIGIN = 'https://app.example';
const TOKENS = { 'tok-a': 'user-a', 'tok-b': 'user-b' };
const supa = async (url, init) => {
  const token = init.headers.authorization.replace('Bearer ', '');
  return TOKENS[token] ? Response.json({ id: TOKENS[token] }) : new Response('{}', { status: 401 });
};

function call(port, { method = 'GET', path, token, body }) {
  return new Promise((resolve, reject) => {
    const headers = { origin: ORIGIN, 'x-supabase-project': PIN, 'x-supabase-anon-key': 'anon', authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

let server; let port; let provider;
before(async () => {
  const config = loadConfig({ BROWSER_SUPABASE_URL: PIN, HYPERBROWSER_API_KEY: 'k', BROWSER_WORKSPACE_ORIGINS: ORIGIN });
  provider = createFakeProvider();
  server = createBrowserService({
    config, fetchImpl: supa, provider, registry: createMemoryRegistry(), browser: createFakeBrowser(),
    logger: { info() {}, warn() {}, error() {} },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(() => new Promise((r) => server.close(r)));

test('user B cannot read, stop or act on user A\'s session over HTTP', async () => {
  const started = await call(port, { method: 'POST', path: '/api/browser/sessions', token: 'tok-a' });
  assert.equal(started.status, 201);
  const id = started.body.sessionId;

  const readByB = await call(port, { path: `/api/browser/sessions/${id}`, token: 'tok-b' });
  const missing = await call(port, { path: '/api/browser/sessions/nope-123', token: 'tok-b' });
  assert.equal(readByB.status, 404);
  assert.equal(readByB.body.code, 'SESSION_NOT_FOUND');
  assert.deepEqual(readByB.body, { ...missing.body, requestId: readByB.body.requestId });

  const stopByB = await call(port, { method: 'DELETE', path: `/api/browser/sessions/${id}`, token: 'tok-b' });
  assert.equal(stopByB.status, 404);
  assert.equal(provider.calls.some(([k, sid]) => k === 'stop' && sid === id), false);

  const readByA = await call(port, { path: `/api/browser/sessions/${id}`, token: 'tok-a' });
  assert.equal(readByA.status, 200);
  assert.equal(readByA.body.sessionId, id);
});

test('the owner can stop their session over HTTP, and the response shape is kept', async () => {
  const started = await call(port, { method: 'POST', path: '/api/browser/sessions', token: 'tok-b' });
  const stopped = await call(port, { method: 'DELETE', path: `/api/browser/sessions/${started.body.sessionId}`, token: 'tok-b' });
  assert.equal(stopped.status, 200);
  assert.deepEqual(stopped.body, { ok: true });
});
