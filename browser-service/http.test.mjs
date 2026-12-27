import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createBrowserService } from './server.mjs';

const originalFetch = globalThis.fetch;
const originalOrigins = process.env.BROWSER_WORKSPACE_ORIGINS;
const originalKey = process.env.HYPERBROWSER_API_KEY;
const originalPin = process.env.BROWSER_SUPABASE_URL;
const sessionStore = new Map();
const stoppedStore = new Map();
const server = createBrowserService({ sessionStore, stoppedStore });
let base;
const calls = [];
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';

before(async () => {
  process.env.BROWSER_WORKSPACE_ORIGINS = 'https://app.example.test';
  process.env.BROWSER_SUPABASE_URL = 'https://project.example.test';
  process.env.HYPERBROWSER_API_KEY = 'test-hyper-key';
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  globalThis.fetch = originalFetch;
  if (originalOrigins === undefined) delete process.env.BROWSER_WORKSPACE_ORIGINS;
  else process.env.BROWSER_WORKSPACE_ORIGINS = originalOrigins;
  if (originalPin === undefined) delete process.env.BROWSER_SUPABASE_URL;
  else process.env.BROWSER_SUPABASE_URL = originalPin;
  if (originalKey === undefined) delete process.env.HYPERBROWSER_API_KEY;
  else process.env.HYPERBROWSER_API_KEY = originalKey;
  await new Promise((resolve) => server.close(resolve));
});

function installMocks({ registryRows = [], registryFailure = false } = {}) {
  calls.length = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    // The HTTP server's own listener is real; only external auth/registry/provider
    // calls are mocked. Pass loopback requests through to the original fetch.
    if (url.startsWith('http://127.0.0.1:') || url.startsWith('http://localhost:')) return originalFetch(input, init);
    calls.push({ url, init });
    if (url.includes('/auth/v1/user')) {
      const token = init.headers.authorization.split(' ')[1];
      if (!['token-a', 'token-b'].includes(token)) return new Response('invalid token', { status: 401 });
      return Response.json({ id: token === 'token-b' ? other : owner });
    }
    if (url.includes('/rest/v1/browser_sessions')) {
      if (registryFailure) return new Response('offline', { status: 503 });
      if (init.method === 'POST') return new Response(null, { status: 201 });
      if (init.method === 'PATCH') {
        const parsed = new URL(url);
        const matches = registryRows.filter((r) =>
          parsed.searchParams.get('user_id') === `eq.${r.user_id}`
          && parsed.searchParams.get('session_id') === `eq.${r.session_id}`);
        return Response.json(matches.map((r) => ({ session_id: r.session_id })));
      }
      const parsed = new URL(url);
      const uid = parsed.searchParams.get('user_id')?.slice(3);
      const sid = parsed.searchParams.get('session_id')?.slice(3);
      const rows = registryRows.filter((r) => r.user_id === uid && (!sid || r.session_id === sid));
      return Response.json(rows);
    }
    if (url.includes('api.hyperbrowser.ai')) {
      if (url.endsWith('/stop')) return new Response(null, { status: 200 });
      return Response.json({ status: 'active', liveUrl: 'https://live.example.test' });
    }
    throw new Error(`Unexpected mocked request: ${url}`);
  };
}

function authHeaders(token = 'token-a') {
  return {
    origin: 'https://app.example.test',
    authorization: `Bearer ${token}`,
    'x-supabase-project': 'https://project.example.test',
    'x-supabase-anon-key': 'public-anon-key',
  };
}

test('health remains public and CORS rejects an unapproved origin', async () => {
  const health = await fetch(`${base}/health`);
  assert.deepEqual(await health.json(), { ok: true });
  const denied = await fetch(`${base}/api/browser/sessions`, {
    method: 'POST', headers: { origin: 'https://evil.example' },
  });
  assert.equal(denied.status, 403);
});

test('browser routes reject invalid authentication before registry/provider access', async () => {
  installMocks();
  const response = await fetch(`${base}/api/browser/sessions/sess-1/action`, {
    method: 'POST',
    headers: { ...authHeaders(), authorization: 'Bearer invalid' , 'content-type':'application/json' },
    body: JSON.stringify({ action: 'inspect' }),
  });
  assert.equal(response.status, 401);
});

test('inspect/live-view route checks the durable registry before local session access', async () => {
  installMocks({ registryRows: [] });
  const response = await fetch(`${base}/api/browser/sessions/session-1`, { headers: authHeaders() });
  assert.equal(response.status, 404);
  assert.ok(calls.some((c) => c.url.includes('/rest/v1/browser_sessions')));
  assert.ok(!calls.some((c) => c.url.includes('api.hyperbrowser.ai')));
});

test('action route denies a session not owned in the registry', async () => {
  installMocks({ registryRows: [] });
  const response = await fetch(`${base}/api/browser/sessions/session-1/action`, {
    method: 'POST', headers: { ...authHeaders(), 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'inspect' }),
  });
  assert.equal(response.status, 404);
});

test('upload route denies a session not owned in the registry', async () => {
  installMocks({ registryRows: [] });
  const response = await fetch(`${base}/api/browser/sessions/session-1/upload`, {
    method: 'POST', headers: { ...authHeaders(), 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'x.txt', mimeType: 'text/plain', base64: '', inputIndex: 0 }),
  });
  assert.equal(response.status, 404);
});

test('downloads route denies a session not owned in the registry', async () => {
  installMocks({ registryRows: [] });
  const response = await fetch(`${base}/api/browser/sessions/session-1/downloads`, { headers: authHeaders() });
  assert.equal(response.status, 404);
});

test('User B cannot use User A registry record', async () => {
  installMocks({ registryRows: [{ user_id: owner, session_id: 'session-a', status: 'active' }] });
  const response = await fetch(`${base}/api/browser/sessions/session-a`, { headers: authHeaders('token-b') });
  assert.equal(response.status, 404);
});

test('registry outage fails closed for inspect/action/upload/download/stop', async () => {
  for (const [path, method, body] of [
    ['/api/browser/sessions/s-1', 'GET'],
    ['/api/browser/sessions/s-1/action', 'POST', { action: 'inspect' }],
    ['/api/browser/sessions/s-1/upload', 'POST', { name:'x', mimeType:'text/plain', base64:'', inputIndex:0 }],
    ['/api/browser/sessions/s-1/downloads', 'GET'],
    ['/api/browser/sessions/s-1', 'DELETE'],
  ]) {
    installMocks({ registryFailure: true });
    const response = await fetch(`${base}${path}`, {
      method, headers: { ...authHeaders(), ...(body ? {'content-type':'application/json'} : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(response.status, 400);
  }
});

test('all tested registry queries explicitly scope the authenticated user', async () => {
  installMocks({ registryRows: [] });
  await fetch(`${base}/api/browser/sessions/session-1`, { headers: authHeaders() });
  const registryCall = calls.find((c) => c.url.includes('/rest/v1/browser_sessions'));
  assert.ok(registryCall);
  assert.match(registryCall.url, /user_id=eq\./);
});



test('DELETE refuses registry outage when no matching live in-memory owner exists', async () => {
  installMocks({ registryFailure: true });
  const response = await fetch(`${base}/api/browser/sessions/outage-no-local`, {
    method: 'DELETE', headers: authHeaders(),
  });
  assert.equal(response.status, 400);
  assert.equal(calls.filter((c) => c.url.endsWith('/stop')).length, 0);
});

test('DELETE stops a live in-memory session during registry outage and reconciles its stale row later', async () => {
  sessionStore.clear();
  stoppedStore.clear();
  const identity = { userId: owner, origin: 'https://project.example.test', anonKey: 'public-anon-key', accessToken: 'token-a' };
  sessionStore.set('live-outage-session', {
    id: 'live-outage-session', userId: owner, identity,
    browser: { close: async () => {} },
  });

  installMocks({ registryFailure: true });
  const first = await fetch(`${base}/api/browser/sessions/live-outage-session`, {
    method: 'DELETE', headers: authHeaders(),
  });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).ok, true);
  assert.equal(sessionStore.has('live-outage-session'), false);
  assert.equal(stoppedStore.has(`${owner}:live-outage-session`), true);
  assert.equal(calls.filter((c) => c.url.endsWith('/stop')).length, 1);

  installMocks({ registryRows: [{ user_id: owner, session_id: 'live-outage-session', status: 'active' }] });
  const second = await fetch(`${base}/api/browser/sessions/live-outage-session`, {
    method: 'DELETE', headers: authHeaders(),
  });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).alreadyStopped, true);
  assert.equal(stoppedStore.has(`${owner}:live-outage-session`), false);
  assert.equal(calls.filter((c) => c.url.endsWith('/stop')).length, 0);
  assert.ok(calls.some((c) => c.init.method === 'PATCH'));
});

test('DELETE retries an owned cleanup_failed registry record', async () => {
  sessionStore.clear();
  stoppedStore.clear();
  installMocks({ registryRows: [{ user_id: owner, session_id: 'cleanup-retry', status: 'cleanup_failed' }] });
  const response = await fetch(`${base}/api/browser/sessions/cleanup-retry`, {
    method: 'DELETE', headers: authHeaders(),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.equal(calls.filter((c) => c.url.endsWith('/stop')).length, 1);
  assert.ok(calls.some((c) => c.init.method === 'PATCH'));
});

test('DELETE denies User B access to User A registry record', async () => {
  sessionStore.clear();
  stoppedStore.clear();
  installMocks({ registryRows: [{ user_id: owner, session_id: 'owned-by-a', status: 'active' }] });
  const response = await fetch(`${base}/api/browser/sessions/owned-by-a`, {
    method: 'DELETE', headers: authHeaders('token-b'),
  });
  assert.equal(response.status, 404);
  assert.equal(calls.filter((c) => c.url.endsWith('/stop')).length, 0);
});
