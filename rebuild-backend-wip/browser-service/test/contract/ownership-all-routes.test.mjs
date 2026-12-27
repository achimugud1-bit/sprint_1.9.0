// Ownership on every session-scoped route. User B must get the same 404 SESSION_NOT_FOUND for user A's session
// as for a session that does not exist, must cause no provider call, and must not disturb user A's session.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { createBrowserService } from '../../src/app/create-app.mjs';
import { loadConfig } from '../../src/config/index.mjs';
import { createMemoryRegistry, createFakeProvider, createFakeBrowser, fetcherFromFetch } from '../helpers/fakes.mjs';

const PIN = 'https://abcdefgh.supabase.co';
const ORIGIN = 'https://app.example';
const TOKENS = { 'tok-a': 'user-a', 'tok-b': 'user-b' };
const authFetch = async (url, init) => {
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
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

let server; let port; let provider; let browser; let registry; let sessionId;
before(async () => {
  const config = loadConfig({ BROWSER_SUPABASE_URL: PIN, HYPERBROWSER_API_KEY: 'k', BROWSER_WORKSPACE_ORIGINS: ORIGIN });
  provider = createFakeProvider();
  provider.downloads = { status: 'completed', downloadsUrl: 'https://files.example/archive.zip' };
  browser = createFakeBrowser({ fileInputs: 1 });
  registry = createMemoryRegistry();
  server = createBrowserService({
    config, fetchImpl: authFetch, provider, registry, browser,
    downloadFetcher: fetcherFromFetch(async () => new Response('ZIPDATA')),
    logger: { info() {}, warn() {}, error() {} },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  const started = await call(port, { method: 'POST', path: '/api/browser/sessions', token: 'tok-a' });
  assert.equal(started.status, 201, `user A starts a session: ${started.status} ${JSON.stringify(started.body)}`);
  sessionId = started.body.sessionId;
});
after(() => new Promise((r) => server.close(r)));

const ROUTES = [
  ['inspect (GET session)', 'GET', (id) => `/api/browser/sessions/${id}`, undefined],
  ['action', 'POST', (id) => `/api/browser/sessions/${id}/action`, { action: 'inspect' }],
  ['upload', 'POST', (id) => `/api/browser/sessions/${id}/upload`, { name: 'a.txt', inputIndex: 0, base64: 'YQ==' }],
  ['download list', 'GET', (id) => `/api/browser/sessions/${id}/downloads`, undefined],
  ['download (legacy JSON)', 'GET', (id) => `/api/browser/sessions/${id}/downloads/downloads-zip`, undefined],
  ['download (raw content)', 'GET', (id) => `/api/browser/sessions/${id}/downloads/downloads-zip/content`, undefined],
  ['stop', 'DELETE', (id) => `/api/browser/sessions/${id}`, undefined],
];

for (const [label, method, path, body] of ROUTES) {
  test(`${label}: user B on user A's session is the same 404 as a missing session, with no provider call`, async () => {
    const providerBefore = provider.calls.length;
    const browserBefore = browser.ops.length;
    const foreign = await call(port, { method, path: path(sessionId), token: 'tok-b', body });
    const missing = await call(port, { method, path: path('no-such-session'), token: 'tok-b', body });
    assert.equal(foreign.status, 404, `foreign ${foreign.status}`);
    assert.equal(foreign.body.code, 'SESSION_NOT_FOUND');
    // requestId is unique per response by design; everything else must be identical.
    assert.equal(typeof foreign.body.requestId, 'string');
    const { requestId: _a, ...foreignRest } = foreign.body;
    const { requestId: _b, ...missingRest } = missing.body;
    assert.deepEqual(foreignRest, missingRest, 'foreign and missing answer identically');
    assert.equal(provider.calls.length, providerBefore, 'no provider call for another user');
    assert.equal(browser.ops.length, browserBefore, 'no browser operation for another user');
  });
}

test('user B\'s attempts leave user A\'s session running and it is still A\'s to stop', async () => {
  const still = await call(port, { path: `/api/browser/sessions/${sessionId}`, token: 'tok-a' });
  assert.equal(still.status, 200, 'user A can still read the session');
  const stopped = await call(port, { method: 'DELETE', path: `/api/browser/sessions/${sessionId}`, token: 'tok-a' });
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body.ok, true);
});
