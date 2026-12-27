// Project-pin integration tests. Every outbound call is mocked and recorded; no real service is contacted.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { request as httpRequest } from 'node:http';
import { createBrowserService } from './server.mjs';

const originalFetch = globalThis.fetch;
const env = { origins: process.env.BROWSER_WORKSPACE_ORIGINS, pin: process.env.BROWSER_SUPABASE_URL, key: process.env.HYPERBROWSER_API_KEY };
const OFFICIAL = 'https://zkvdlbcjytvehiteqklg.supabase.co';
const FOREIGN = 'https://attacker-project.supabase.co';
let userCounter = 0;
let currentUser = '';
const server = createBrowserService({ sessionStore: new Map(), stoppedStore: new Map() });
let base;
let outbound = [];

before(async () => {
  process.env.BROWSER_WORKSPACE_ORIGINS = 'https://app.example.test';
  process.env.HYPERBROWSER_API_KEY = 'test-hyper-key';
  process.env.BROWSER_SUPABASE_URL = OFFICIAL;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  globalThis.fetch = originalFetch;
  for (const [key, name] of [[env.origins, 'BROWSER_WORKSPACE_ORIGINS'], [env.pin, 'BROWSER_SUPABASE_URL'], [env.key, 'HYPERBROWSER_API_KEY']]) {
    if (key === undefined) delete process.env[name]; else process.env[name] = key;
  }
  await new Promise((resolve) => server.close(resolve));
});

function mockUpstream({ authOk = true } = {}) {
  outbound = [];
  // A fresh user per request: the service limits each user to one session start every five seconds.
  userCounter += 1;
  currentUser = `33333333-3333-4333-8333-${String(userCounter).padStart(12, '0')}`;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1:')) return originalFetch(input, init);
    outbound.push(url);
    if (url.includes('/auth/v1/user')) {
      return authOk ? Response.json({ id: currentUser }) : new Response('{}', { status: 401 });
    }
    if (url.includes('/rest/v1/browser_sessions')) return Response.json([]);
    if (url.includes('api.hyperbrowser.ai')) return Response.json({ id: 'should-not-happen', wsEndpoint: 'ws://x', liveUrl: 'https://x' });
    throw new Error(`unexpected mocked call ${url}`);
  };
}

const headers = (project, { auth = 'Bearer token-a', anon = 'public-anon-key' } = {}) => {
  const h = { origin: 'https://app.example.test', 'content-type': 'application/json', authorization: auth, 'x-supabase-anon-key': anon };
  if (project !== undefined) h['x-supabase-project'] = project;
  return h;
};
const createSession = (h) => fetch(`${base}/api/browser/sessions`, { method: 'POST', headers: h, body: '{}' });
const providerCalls = () => outbound.filter((url) => url.includes('api.hyperbrowser.ai') || url.includes('/api/session'));
const withPin = async (value, fn) => {
  const previous = process.env.BROWSER_SUPABASE_URL;
  if (value === undefined) delete process.env.BROWSER_SUPABASE_URL; else process.env.BROWSER_SUPABASE_URL = value;
  try { return await fn(); } finally { process.env.BROWSER_SUPABASE_URL = previous; }
};

test('1. the correct project passes the pin and authenticates only against the pinned origin', async () => {
  mockUpstream();
  const r = await createSession(headers(OFFICIAL));
  // The mocked provider does not model the full start flow, so the request may fail later.
  // What matters here is that it got past the pin and reached authentication for the pinned project.
  assert.ok(![401, 403, 503].includes(r.status), `unexpected gate status ${r.status}`);
  assert.ok(outbound.some((url) => url === `${OFFICIAL}/auth/v1/user`));
  assert.equal(outbound.some((url) => url.startsWith(FOREIGN)), false);
});

test('2. a foreign project is rejected with 403 before any authentication or provider call', async () => {
  mockUpstream();
  const r = await createSession(headers(FOREIGN));
  assert.equal(r.status, 403);
  const body = await r.json();
  assert.equal(body.code, 'PROJECT_NOT_SUPPORTED');
  assert.match(body.error, /official Sprint Command project/);
  assert.deepEqual(outbound, []);
});

test('3. a missing project header is rejected with 401 before any outbound call', async () => {
  mockUpstream();
  const r = await createSession(headers(undefined));
  assert.equal(r.status, 401);
  assert.deepEqual(outbound, []);
});

test('4. malformed project headers are rejected with 401 before any outbound call', async () => {
  for (const value of ['not a url', 'http://zkvdlbcjytvehiteqklg.supabase.co', 'https://user:pw@zkvdlbcjytvehiteqklg.supabase.co', `${OFFICIAL}/path`, `${OFFICIAL}?x=1`]) {
    mockUpstream();
    const r = await createSession(headers(value));
    assert.equal(r.status, 401, value);
    assert.deepEqual(outbound, [], value);
  }
});

test('5. missing server configuration fails closed with 503 and leaves /health working', async () => {
  await withPin(undefined, async () => {
    mockUpstream();
    const r = await createSession(headers(OFFICIAL));
    assert.equal(r.status, 503);
    assert.deepEqual(outbound, []);
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
  });
});

test('6. malformed server configuration fails closed with 503', async () => {
  for (const value of ['http://zkvdlbcjytvehiteqklg.supabase.co', `${OFFICIAL}/path`, 'not a url']) {
    await withPin(value, async () => {
      mockUpstream();
      const r = await createSession(headers(OFFICIAL));
      assert.equal(r.status, 503, value);
      assert.deepEqual(outbound, [], value);
    });
  }
});

test('7. rejected requests never create Hyperbrowser sessions or profiles', async () => {
  const cases = [
    () => createSession(headers(FOREIGN)),
    () => createSession(headers(undefined)),
    () => createSession(headers('not a url')),
    () => withPin(undefined, () => createSession(headers(OFFICIAL))),
  ];
  for (const attempt of cases) {
    mockUpstream();
    await attempt();
    assert.deepEqual(providerCalls(), []);
    assert.equal(outbound.some((url) => url.includes('/api/profile')), false);
  }
});

test('8. a trailing slash on the official project URL passes the pin', async () => {
  mockUpstream();
  const r = await createSession(headers(`${OFFICIAL}/`));
  assert.ok(![401, 403, 503].includes(r.status), `unexpected gate status ${r.status}`);
  assert.ok(outbound.some((url) => url === `${OFFICIAL}/auth/v1/user`));
});

test('9. an invalid bearer token is still rejected by the pinned project', async () => {
  mockUpstream({ authOk: false });
  const r = await createSession(headers(OFFICIAL, { auth: 'Bearer bad-token' }));
  assert.equal(r.status, 401);
  assert.deepEqual(providerCalls(), []);
});

// Raw HTTP so each duplicate header value is sent as its own header line (fetch cannot do this reliably).
function rawPost(pathname, requestHeaders) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${base}${pathname}`, { method: 'POST', headers: { ...requestHeaders, 'content-length': 2 } }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    req.end('{}');
  });
}

test('10. duplicate x-supabase-project headers are rejected before any outbound call', async () => {
  for (const values of [[OFFICIAL, OFFICIAL], [OFFICIAL, FOREIGN], [FOREIGN, OFFICIAL]]) {
    mockUpstream();
    const r = await rawPost('/api/browser/sessions', { ...headers(undefined), 'x-supabase-project': values });
    assert.equal(r.status, 401, values.join(' | '));
    assert.match(r.body.error, /Sign in to cloud sync/, values.join(' | '));
    assert.deepEqual(outbound, [], values.join(' | '));
    assert.deepEqual(providerCalls(), [], values.join(' | '));
  }
});

test('11. other 403 responses (a disallowed origin) keep their own shape and carry no project code', async () => {
  mockUpstream();
  const r = await createSession({ ...headers(OFFICIAL), origin: 'https://evil.example.test' });
  assert.equal(r.status, 403);
  const body = await r.json();
  assert.equal(body.error, 'Origin not allowed.');
  assert.equal(body.code, undefined);
  assert.deepEqual(outbound, []);
});
