import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHyperbrowserClient, profileNameFor } from '../../src/provider/hyperbrowser/client.mjs';
import { createSupabaseRegistry } from '../../src/registry/supabase-registry.mjs';

const ID = { userId: 'user-a', origin: 'https://abcdefgh.supabase.co', anonKey: 'anon-public', accessToken: 'user-jwt' };

function fetchSeq(responses, calls = []) {
  let i = 0;
  return async (url, init) => {
    calls.push({ url: String(url), init });
    const r = responses[Math.min(i, responses.length - 1)];
    i += 1;
    if (r instanceof Error) throw r;
    return r;
  };
}

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

test('profile names are stable per user and do not reveal the user id', () => {
  const name = profileNameFor('user-a');
  assert.equal(name, profileNameFor('user-a'));
  assert.match(name, /^sprint-command-[a-f0-9]{24}$/);
  assert.equal(name.includes('user-a'), false);
});

test('provider: a failed profile lookup does not create a second profile', async () => {
  const calls = [];
  const client = createHyperbrowserClient({ apiKey: 'hb_key', fetchImpl: fetchSeq([new Response('nope', { status: 500 })], calls) });
  await assert.rejects(client.findOrCreateProfile('user-a'), (e) => e.code === 'UPSTREAM_UNAVAILABLE');
  assert.equal(calls.length, 1);
  assert.equal(calls.some((c) => c.url.endsWith('/api/profile') && c.init.method === 'POST'), false);
});

test('provider: the API key is sent server-side and never appears in an error', async () => {
  const calls = [];
  const client = createHyperbrowserClient({ apiKey: 'hb_SECRET', fetchImpl: fetchSeq([new Response('provider said hb_SECRET', { status: 500 })], calls) });
  await assert.rejects(client.createSession('p1'), (e) => {
    assert.equal(e.code, 'UPSTREAM_UNAVAILABLE');
    assert.equal(e.status, 502);
    assert.equal(e.message.includes('hb_SECRET'), false);
    return true;
  });
  assert.equal(calls[0].init.headers['x-api-key'], 'hb_SECRET');
});

test('provider: a create timeout maps to 504 and is never retried', async () => {
  const calls = [];
  const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
  const client = createHyperbrowserClient({ apiKey: 'k', fetchImpl: fetchSeq([timeout], calls) });
  await assert.rejects(client.createSession('p1'), (e) => e.code === 'UPSTREAM_TIMEOUT' && e.status === 504);
  assert.equal(calls.length, 1);
});

test('provider: create returns the reported fields; stop returns the provider verdict', async () => {
  const client = createHyperbrowserClient({ apiKey: 'k', fetchImpl: fetchSeq([json({ id: 's1', wsEndpoint: 'wss://x', liveUrl: 'https://l' }), new Response('', { status: 200 })]) });
  assert.deepEqual(await client.createSession('p1'), { id: 's1', wsEndpoint: 'wss://x', liveUrl: 'https://l' });
  assert.equal(await client.stopSession('s1'), true);
});

test('provider: a non-JSON create response is a 502, not a crash', async () => {
  const client = createHyperbrowserClient({ apiKey: 'k', fetchImpl: fetchSeq([new Response('<html>', { status: 200 })]) });
  await assert.rejects(client.createSession('p1'), (e) => e.code === 'UPSTREAM_UNAVAILABLE');
});

test('registry: every query is filtered to the caller and uses their token, never a service key', async () => {
  const calls = [];
  const reg = createSupabaseRegistry({ fetchImpl: fetchSeq([json([{ session_id: 's1', user_id: 'user-a', status: 'active' }])], calls) });
  await reg.getOwnedActive(ID, 's1');
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, '/rest/v1/browser_sessions');
  assert.equal(url.searchParams.get('user_id'), 'eq.user-a');
  assert.equal(url.searchParams.get('session_id'), 'eq.s1');
  assert.equal(calls[0].init.headers.authorization, 'Bearer user-jwt');
  assert.equal(calls[0].init.headers.apikey, 'anon-public');
});

test('registry: failures never echo database response bodies', async () => {
  const reg = createSupabaseRegistry({ fetchImpl: fetchSeq([new Response('row leak: user-a secret', { status: 500 })]) });
  await assert.rejects(reg.listOwned(ID), (e) => {
    assert.equal(e.code, 'UPSTREAM_UNAVAILABLE');
    assert.equal(e.message.includes('leak'), false);
    return true;
  });
});

test('registry: a timeout is UPSTREAM_TIMEOUT and an invalid body is UPSTREAM_UNAVAILABLE', async () => {
  const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
  const r1 = createSupabaseRegistry({ fetchImpl: fetchSeq([timeout]) });
  await assert.rejects(r1.listOwned(ID), (e) => e.code === 'UPSTREAM_TIMEOUT');
  const r2 = createSupabaseRegistry({ fetchImpl: fetchSeq([json({ not: 'array' })]) });
  await assert.rejects(r2.listOwned(ID), (e) => e.code === 'UPSTREAM_UNAVAILABLE');
});

test('registry: refuses to run without a verified identity', async () => {
  const reg = createSupabaseRegistry({ fetchImpl: fetchSeq([json([])]) });
  await assert.rejects(reg.listOwned({ userId: '' }), (e) => e.code === 'AUTH_REQUIRED');
});
