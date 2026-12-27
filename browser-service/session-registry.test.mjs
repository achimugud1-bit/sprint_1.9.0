import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  listOwnedActiveSessions,
  getOwnedSession,
  registerSession,
  updateSessionStatus,
} from './session-registry.mjs';

const originalFetch = globalThis.fetch;
const identityA = {
  userId: '11111111-1111-4111-8111-111111111111',
  origin: 'https://project.example.test',
  anonKey: 'public-anon-key',
  accessToken: 'user-a-access-token',
};

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('registers a new session using the verified user JWT and user ID', async () => {
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return new Response(null, { status: 201 });
  };

  await registerSession(identityA, 'session-123');

  assert.match(captured.url, /\/rest\/v1\/browser_sessions$/);
  assert.equal(captured.init.method, 'POST');
  assert.equal(captured.init.headers.apikey, identityA.anonKey);
  assert.equal(captured.init.headers.authorization, `Bearer ${identityA.accessToken}`);
  assert.deepEqual(JSON.parse(captured.init.body), {
    user_id: identityA.userId,
    session_id: 'session-123',
    status: 'active',
  });
});

test('rejects registration when Supabase cannot persist ownership', async () => {
  globalThis.fetch = async () => new Response('unavailable', { status: 503 });
  await assert.rejects(registerSession(identityA, 'session-456'), /registry request failed \(503\)/);
});

test('updates a session only when the authenticated user owns the row', async () => {
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return Response.json([{ session_id: 'session-123' }]);
  };

  await updateSessionStatus(identityA, 'session-123', 'stopped');

  const parsed = new URL(captured.url);
  assert.equal(parsed.searchParams.get('user_id'), `eq.${identityA.userId}`);
  assert.equal(parsed.searchParams.get('session_id'), 'eq.session-123');
  assert.equal(captured.init.method, 'PATCH');
  assert.equal(JSON.parse(captured.init.body).status, 'stopped');
  assert.ok(JSON.parse(captured.init.body).ended_at);
});

test('fails closed when an ownership update matches no row', async () => {
  globalThis.fetch = async () => Response.json([]);
  await assert.rejects(
    updateSessionStatus(identityA, 'someone-elses-session', 'stopping'),
    /ownership record could not be updated/,
  );
});

test('lists only active, stopping, or failed-cleanup rows for the signed-in user', async () => {
  let captured;
  globalThis.fetch = async (url) => {
    captured = String(url);
    return Response.json([{ session_id: 'session-123', status: 'active' }]);
  };

  const rows = await listOwnedActiveSessions(identityA);
  const parsed = new URL(captured);
  assert.equal(parsed.searchParams.get('user_id'), `eq.${identityA.userId}`);
  assert.equal(parsed.searchParams.get('status'), 'in.(active,stopping,cleanup_failed)');
  assert.equal(rows[0].session_id, 'session-123');
});

test('rejects registry calls without a verified user token', async () => {
  await assert.rejects(
    listOwnedActiveSessions({ ...identityA, accessToken: '' }),
    /verified cloud identity/,
  );
});


test('manual stop lookup includes only this user active, stopping, or cleanup_failed rows', async () => {
  let captured;
  globalThis.fetch = async (url) => { captured = String(url); return Response.json([{ user_id: identityA.userId, session_id: 'session-retry', status: 'cleanup_failed' }]); };
  const row = await getOwnedSession(identityA, 'session-retry');
  const parsed = new URL(captured);
  assert.equal(parsed.searchParams.get('user_id'), `eq.${identityA.userId}`);
  assert.equal(parsed.searchParams.get('session_id'), 'eq.session-retry');
  assert.equal(parsed.searchParams.get('status'), 'in.(active,stopping,cleanup_failed)');
  assert.equal(row.status, 'cleanup_failed');
});


test('registry errors never leak response bodies or credentials into messages', async () => {
  globalThis.fetch = async () => new Response('SECRET_TOKEN=private-key database detail', { status: 503 });
  await assert.rejects(listOwnedActiveSessions(identityA), (error) => {
    assert.match(error.message, /503/);
    assert.doesNotMatch(error.message, /SECRET_TOKEN|private-key|database detail/);
    return true;
  });
});
