import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBrowserService } from './server.mjs';

const originalFetch = globalThis.fetch;
const ORIGIN = 'https://project.example.test';
const ANON = 'anon-test-key';
process.env.BROWSER_WORKSPACE_ORIGINS = 'https://app.example.test';
process.env.BROWSER_SUPABASE_URL = 'https://project.example.test';
process.env.HYPERBROWSER_API_KEY = 'hyper-test-key';

function setup(userId, token) {
  const st = {
    registryDown: false,
    rows: [{ user_id: userId, session_id: 'live-1', status: 'active' }],
    stops: [], patches: [],
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('127.0.0.1')) return originalFetch(input, init);
    const method = init.method ?? 'GET';
    if (url.includes('/auth/v1/user')) {
      return init.headers.authorization === `Bearer ${token}` ? Response.json({ id: userId }) : new Response('{}', { status: 401 });
    }
    if (url.includes('/rest/v1/browser_sessions')) {
      if (st.registryDown) return new Response('down', { status: 503 });
      const p = new URL(url);
      const sid = p.searchParams.get('session_id')?.replace(/^eq\./, '');
      if (method === 'PATCH') {
        const body = JSON.parse(init.body);
        st.patches.push({ sid, status: body.status });
        const hit = st.rows.filter((r) => r.session_id === sid);
        hit.forEach((r) => { r.status = body.status; });
        return Response.json(hit.map((r) => ({ session_id: r.session_id })));
      }
      const s = p.searchParams.get('status');
      let rows = st.rows.filter((r) => !sid || r.session_id === sid);
      if (s) {
        const allowed = s.startsWith('in.(') ? s.slice(4, -1).split(',') : [s.replace(/^eq\./, '')];
        rows = rows.filter((r) => allowed.includes(r.status));
      }
      return Response.json(rows.map((r) => ({ session_id: r.session_id, user_id: r.user_id, status: r.status })));
    }
    if (url.includes('api.hyperbrowser.ai')) {
      if (url.includes('/api/profiles?')) {
        return Response.json({ profiles: [{ id: 'p', name: new URL(url).searchParams.get('name') }] });
      }
      if (method === 'POST' && url.endsWith('/api/session')) return new Response('no capacity', { status: 500 });
      if (url.includes('/api/session/') && url.endsWith('/stop')) {
        st.stops.push(decodeURIComponent(url.split('/api/session/')[1].split('/stop')[0]));
        return new Response(null, { status: 200 });
      }
    }
    throw new Error(`unexpected mocked call ${method} ${url}`);
  };
  const sessionStore = new Map([['live-1', {
    id: 'live-1', userId, liveViewUrl: '',
    identity: { userId, origin: ORIGIN, anonKey: ANON, accessToken: token },
    browser: { close: async () => {} }, context: {},
  }]]);
  const stoppedStore = new Map();
  const server = createBrowserService({ sessionStore, stoppedStore });
  return { st, server };
}

async function open(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}
async function close(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}
const headers = (token) => ({
  origin: 'https://app.example.test', authorization: `Bearer ${token}`,
  'x-supabase-project': ORIGIN, 'x-supabase-anon-key': ANON,
});

test('R1: registry outage with a live in-memory session stops once and warns', async () => {
  const token = 'tok-r1';
  const { st, server } = setup('aaaaaaaa-1111-4111-8111-111111111111', token);
  try {
    st.registryDown = true;
    const base = await open(server);
    const r = await fetch(`${base}/api/browser/sessions/live-1`, { method: 'DELETE', headers: headers(token) });
    const body = await r.json();
    assert.equal(r.status, 200);
    assert.ok(body.warning);
    assert.deepEqual(st.stops, ['live-1']);
  } finally { await close(server); globalThis.fetch = originalFetch; }
});

test('R2: after the registry recovers, DELETE reconciles the row without a second provider stop', async () => {
  const token = 'tok-r2';
  const { st, server } = setup('bbbbbbbb-2222-4222-8222-222222222222', token);
  try {
    const base = await open(server);
    st.registryDown = true;
    await fetch(`${base}/api/browser/sessions/live-1`, { method: 'DELETE', headers: headers(token) });
    st.registryDown = false;
    const r = await fetch(`${base}/api/browser/sessions/live-1`, { method: 'DELETE', headers: headers(token) });
    assert.equal(r.status, 200);
    assert.deepEqual(st.stops, ['live-1']);
    assert.equal(st.rows[0].status, 'stopped');
  } finally { await close(server); globalThis.fetch = originalFetch; }
});

test('R3: after the registry recovers, starting a new session does not stop a confirmed session again', async () => {
  const token = 'tok-r3';
  const { st, server } = setup('cccccccc-3333-4333-8333-333333333333', token);
  try {
    const base = await open(server);
    st.registryDown = true;
    await fetch(`${base}/api/browser/sessions/live-1`, { method: 'DELETE', headers: headers(token) });
    st.registryDown = false;
    await fetch(`${base}/api/browser/sessions`, { method: 'POST', headers: headers(token) });
    assert.deepEqual(st.stops, ['live-1'], `provider stops: ${JSON.stringify(st.stops)}`);
    assert.equal(st.rows[0].status, 'stopped');
  } finally { await close(server); globalThis.fetch = originalFetch; }
});
