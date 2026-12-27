// Stop-marker lifecycle regression tests. All provider and registry calls are mocked;
// stores are injected. No real Hyperbrowser or Supabase requests are made.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBrowserService } from './server.mjs';

const originalFetch = globalThis.fetch;
const ORIGIN = 'https://project.example.test';
const ANON = 'anon-test-key';
process.env.BROWSER_WORKSPACE_ORIGINS = 'https://app.example.test';
process.env.BROWSER_SUPABASE_URL = 'https://project.example.test';
process.env.HYPERBROWSER_API_KEY = 'hyper-test-key';
const START_WINDOW_MS = 5200; // the service allows one new start per 5 seconds per user

function harness({ userId, rows = [], live = false }) {
  const token = `tok-${userId}`;
  const st = {
    rows: rows.map((r) => ({ user_id: userId, ...r })),
    registryDown: false,   // every registry call fails
    patchFail: null,       // fail only PATCH requests setting this status
    stops: [],             // provider stop calls, by session id
    stopOk: true,          // provider confirms stops
    createMode: 'ok',      // 'ok' returns a new session; 'fail' returns a provider error
    created: 0,
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('127.0.0.1') && !url.includes(':9/')) return originalFetch(input, init);
    const method = init.method ?? 'GET';
    if (url.includes('/rest/v1/browser_sessions')) {
      if (st.registryDown) return new Response('down', { status: 503 });
      const q = new URL(url).searchParams;
      const sid = q.get('session_id')?.replace(/^eq\./, '');
      const statusFilter = q.get('status');
      if (method === 'POST') {
        const body = JSON.parse(init.body);
        st.rows.push({ user_id: body.user_id, session_id: body.session_id, status: body.status });
        return new Response(null, { status: 201 });
      }
      if (method === 'PATCH') {
        const body = JSON.parse(init.body);
        if (st.patchFail === body.status) return new Response('down', { status: 500 });
        const hit = st.rows.filter((r) => r.user_id === userId && (!sid || r.session_id === sid));
        hit.forEach((r) => { r.status = body.status; });
        return Response.json(hit.map((r) => ({ session_id: r.session_id })));
      }
      let rows = st.rows.filter((r) => r.user_id === userId && (!sid || r.session_id === sid));
      if (statusFilter) {
        const allowed = statusFilter.startsWith('in.(') ? statusFilter.slice(4, -1).split(',') : [statusFilter.replace(/^eq\./, '')];
        rows = rows.filter((r) => allowed.includes(r.status));
      }
      return Response.json(rows.map((r) => ({ session_id: r.session_id, user_id: r.user_id, status: r.status })));
    }
    if (url.includes('/auth/v1/user')) return Response.json({ id: userId });
    if (url.includes('api.hyperbrowser.ai')) {
      if (url.includes('/api/profiles?')) {
        return Response.json({ profiles: [{ id: 'profile-1', name: new URL(url).searchParams.get('name') }] });
      }
      if (method === 'POST' && url.endsWith('/api/session')) {
        if (st.createMode === 'fail') return new Response('no capacity', { status: 500 });
        st.created += 1;
        return Response.json({
          id: `new-${st.created}`,
          wsEndpoint: 'ws://127.0.0.1:9/devtools/browser/unreachable',
          liveUrl: 'https://live.example.test/unreachable',
        });
      }
      if (method === 'PUT' && url.endsWith('/stop')) {
        st.stops.push(decodeURIComponent(url.split('/api/session/')[1].split('/stop')[0]));
        return new Response(null, { status: st.stopOk ? 200 : 500 });
      }
    }
    throw new Error(`unexpected mocked call ${method} ${url}`);
  };

  const sessionStore = new Map();
  if (live) {
    sessionStore.set('live-1', {
      id: 'live-1', userId, liveViewUrl: '',
      identity: { userId, origin: ORIGIN, anonKey: ANON, accessToken: token },
      browser: { close: async () => {} }, context: {},
    });
  }
  const stoppedStore = new Map();
  const server = createBrowserService({ sessionStore, stoppedStore });
  return {
    st, sessionStore, stoppedStore, server,
    async start() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${server.address().port}`;
    },
    async stop() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      globalThis.fetch = originalFetch;
    },
    headers: () => ({
      origin: 'https://app.example.test', authorization: `Bearer ${token}`,
      'x-supabase-project': ORIGIN, 'x-supabase-anon-key': ANON,
    }),
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const del = (h, base, id = 'live-1') => fetch(`${base}/api/browser/sessions/${id}`, { method: 'DELETE', headers: h.headers() });
const post = (h, base) => fetch(`${base}/api/browser/sessions`, { method: 'POST', headers: h.headers() });

test('1. confirmed stop + successful registry update leaves no marker', async () => {
  const h = harness({ userId: 'u1-0000-4000-8000-000000000001', rows: [{ session_id: 'live-1', status: 'active' }], live: true });
  try {
    const base = await h.start();
    const r = await del(h, base);
    assert.equal(r.status, 200);
    assert.deepEqual(h.st.stops, ['live-1']);
    assert.equal(h.st.rows[0].status, 'stopped');
    assert.equal(h.stoppedStore.size, 0, 'no marker should be retained');
  } finally { await h.stop(); }
});

test('2. confirmed stop + failed registry update retains a marker', async () => {
  const h = harness({ userId: 'u2-0000-4000-8000-000000000002', rows: [{ session_id: 'live-1', status: 'active' }], live: true });
  try {
    const base = await h.start();
    h.st.registryDown = true;
    const r = await del(h, base);
    assert.equal(r.status, 200);
    assert.ok((await r.json()).warning);
    assert.deepEqual(h.st.stops, ['live-1']);
    assert.equal(h.stoppedStore.has(`u2-0000-4000-8000-000000000002:live-1`), true);
  } finally { await h.stop(); }
});

test('3. later cleanup reconciles the stale row without another provider stop', async () => {
  const userId = 'u3-0000-4000-8000-000000000003';
  const h = harness({ userId, rows: [{ session_id: 'live-1', status: 'active' }], live: true });
  try {
    const base = await h.start();
    h.st.registryDown = true;
    await del(h, base);
    h.st.registryDown = false;
    h.st.createMode = 'fail';
    await post(h, base); // start attempt runs orphan cleanup first, then fails at provider create
    assert.deepEqual(h.st.stops, ['live-1'], `provider stops: ${JSON.stringify(h.st.stops)}`);
    assert.equal(h.st.rows[0].status, 'stopped');
  } finally { await h.stop(); }
});

test('4. marker is removed after successful reconciliation', async () => {
  const userId = 'u4-0000-4000-8000-000000000004';
  const h = harness({ userId, rows: [{ session_id: 'live-1', status: 'active' }], live: true });
  try {
    const base = await h.start();
    h.st.registryDown = true;
    await del(h, base);
    assert.equal(h.stoppedStore.size, 1, 'marker should exist before reconciliation');
    h.st.registryDown = false;
    h.st.createMode = 'fail';
    await post(h, base);
    assert.equal(h.stoppedStore.size, 0, 'marker should be removed after reconciliation');
  } finally { await h.stop(); }
});

test('5. failed reconciliation keeps the marker, then succeeds on retry without a provider stop', async () => {
  const userId = 'u5-0000-4000-8000-000000000005';
  const h = harness({ userId, rows: [{ session_id: 'live-1', status: 'active' }], live: true });
  try {
    const base = await h.start();
    h.st.registryDown = true;
    await del(h, base);
    h.st.registryDown = false;
    h.st.patchFail = 'stopped';
    h.st.createMode = 'fail';
    await post(h, base);
    assert.equal(h.stoppedStore.size, 1, 'marker must survive a failed reconciliation');
    assert.deepEqual(h.st.stops, ['live-1']);
    await sleep(START_WINDOW_MS);
    h.st.patchFail = null;
    await post(h, base);
    assert.equal(h.stoppedStore.size, 0);
    assert.deepEqual(h.st.stops, ['live-1']);
    assert.equal(h.st.rows[0].status, 'stopped');
  } finally { await h.stop(); }
});

test('6. connection failure + confirmed stop + failed registry update does not repeat the stop', async () => {
  const userId = 'u6-0000-4000-8000-000000000006';
  const h = harness({ userId });
  try {
    const base = await h.start();
    h.st.patchFail = 'stopped';
    const first = await post(h, base);
    assert.equal(first.status >= 400, true, 'the browser connection fails in this test');
    assert.deepEqual(h.st.stops, ['new-1']);
    assert.equal(h.stoppedStore.has(`${userId}:new-1`), true, 'marker must be kept for the unrecorded stop');
    await sleep(START_WINDOW_MS);
    h.st.patchFail = null;
    h.st.createMode = 'fail';
    await post(h, base); // cleanup reconciles new-1
    assert.deepEqual(h.st.stops, ['new-1'], `provider stops: ${JSON.stringify(h.st.stops)}`);
    assert.equal(h.st.rows[0].status, 'stopped');
    assert.equal(h.stoppedStore.size, 0);
  } finally { await h.stop(); }
});

test('7. connection failure + unconfirmed stop preserves cleanup_failed behaviour', async () => {
  const userId = 'u7-0000-4000-8000-000000000007';
  const h = harness({ userId });
  try {
    const base = await h.start();
    h.st.stopOk = false;
    const first = await post(h, base);
    assert.equal(first.status >= 400, true);
    assert.deepEqual(h.st.stops, ['new-1']);
    assert.equal(h.st.rows[0].status, 'cleanup_failed');
    assert.equal(h.stoppedStore.size, 0, 'no marker for an unconfirmed stop');
    await sleep(START_WINDOW_MS);
    h.st.stopOk = true;
    h.st.createMode = 'fail';
    await post(h, base); // cleanup_failed rows are retried through the normal stop path
    assert.deepEqual(h.st.stops, ['new-1', 'new-1']);
    assert.equal(h.st.rows[0].status, 'stopped');
  } finally { await h.stop(); }
});

test('8. a stale marker is dropped when the registry no longer lists the session', async () => {
  const userId = 'u8-0000-4000-8000-000000000008';
  const h = harness({ userId, rows: [{ session_id: 'live-1', status: 'active' }], live: true });
  try {
    const base = await h.start();
    h.st.registryDown = true;
    await del(h, base);
    assert.equal(h.stoppedStore.size, 1);
    h.st.registryDown = false;
    h.st.rows[0].status = 'stopped'; // record already settled elsewhere
    h.st.createMode = 'fail';
    await post(h, base);
    assert.equal(h.stoppedStore.size, 0, 'stale marker should be pruned');
    assert.deepEqual(h.st.stops, ['live-1'], 'no provider stop for a settled record');
  } finally { await h.stop(); }
});

test('9. connection failure after a confirmed stop with a failed record update says so', async () => {
  const userId = 'u9-0000-4000-8000-000000000009';
  const h = harness({ userId });
  try {
    const base = await h.start();
    h.st.patchFail = 'stopped';
    const r = await post(h, base);
    const body = await r.json();
    assert.equal(r.status >= 400, true);
    assert.match(body.error, /provider confirmed the session was stopped, but its record could not be updated/);
    assert.deepEqual(h.st.stops, ['new-1']);
  } finally { await h.stop(); }
});

test('10. connection failure with a recorded stop uses the ordinary message', async () => {
  const userId = 'u10-0000-4000-8000-00000000000a';
  const h = harness({ userId });
  try {
    const base = await h.start();
    const r = await post(h, base);
    const body = await r.json();
    assert.equal(r.status >= 400, true);
    assert.doesNotMatch(body.error, /could not be updated/);
    assert.deepEqual(h.st.stops, ['new-1']);
    assert.equal(h.st.rows[0].status, 'stopped');
    assert.equal(h.stoppedStore.size, 0);
  } finally { await h.stop(); }
});
