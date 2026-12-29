// AI provider slots: encrypted server-side storage, ownership isolation, masking, and the Groq chat proxy.
// Supabase auth, the slot table (with row-level security emulated per token owner) and Groq are faked on
// globalThis.fetch so the real route code runs end to end without network access.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { createBrowserService } from './server.mjs';
import { decryptKey, encryptKey, loadCredentialKey, pickChatModel } from './ai-slots.mjs';

const PROJECT = 'https://project.example.test';
const ORIGIN = 'https://app.example.test';
const KEY_A = 'gsk_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1111';
const KEY_B = 'gsk_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2222';
const TOKENS = { 'token-a': 'user-a', 'token-b': 'user-b' };
const ANON = 'anon-key-test';
const originalFetch = globalThis.fetch;
const originalOrigins = process.env.BROWSER_WORKSPACE_ORIGINS;
const originalCredKey = process.env.AI_CREDENTIAL_KEY;
const originalHyper = process.env.HYPERBROWSER_API_KEY;

let db;
let groqCalls;
let groqMode;
let storageFail;

function resetFakes() {
  db = new Map(); // `${user_id}:${slot}` -> row
  groqCalls = [];
  groqMode = 'ok';
  storageFail = false;
}

function fakeFetch(input, init = {}) {
  const url = new URL(typeof input === 'string' ? input : input.url);
  const headers = new Headers(init.headers ?? {});
  if (url.origin === PROJECT && url.pathname === '/auth/v1/user') {
    const token = (headers.get('authorization') ?? '').replace(/^Bearer /, '');
    const user = TOKENS[token];
    if (!user || headers.get('apikey') !== ANON) return Promise.resolve(new Response('{}', { status: 401 }));
    return Promise.resolve(Response.json({ id: user }));
  }
  if (url.origin === PROJECT && url.pathname === '/rest/v1/ai_provider_slots') {
    if (storageFail) return Promise.resolve(new Response('boom', { status: 500 }));
    const token = (headers.get('authorization') ?? '').replace(/^Bearer /, '');
    const caller = TOKENS[token];
    if (!caller) return Promise.resolve(new Response('{}', { status: 401 }));
    return Promise.resolve(restFake(url, init, caller));
  }
  if (url.hostname === 'api.groq.com') {
    groqCalls.push({ auth: headers.get('authorization'), body: JSON.parse(init.body) });
    if (groqMode === 'unauthorized') {
      return Promise.resolve(new Response(`{"error":{"message":"Invalid key ${KEY_A}"}}`, { status: 401, headers: { 'content-type': 'application/json' } }));
    }
    const sse = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n';
    return Promise.resolve(new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  }
  return originalFetch(input, init);
}

// Emulates the table with row-level security: a caller only ever sees and changes rows owned by their token.
function restFake(url, init, caller) {
  const method = init.method ?? 'GET';
  const slotParam = url.searchParams.get('slot');
  const userParam = url.searchParams.get('user_id');
  const inScope = (row) => row.user_id === caller && (!userParam || userParam === `eq.${row.user_id}`)
    && (!slotParam || slotParam === `eq.${row.slot}`);
  if (method === 'GET') {
    return Response.json([...db.values()].filter(inScope));
  }
  if (method === 'POST') {
    const row = JSON.parse(init.body);
    if (row.user_id !== caller) return new Response('{}', { status: 403 });
    db.set(`${row.user_id}:${row.slot}`, row);
    return Response.json([row], { status: 201 });
  }
  if (method === 'PATCH') {
    const patch = JSON.parse(init.body);
    const rows = [...db.values()].filter(inScope);
    rows.forEach((row) => Object.assign(row, patch));
    return Response.json(rows);
  }
  if (method === 'DELETE') {
    for (const row of [...db.values()].filter(inScope)) db.delete(`${row.user_id}:${row.slot}`);
    return new Response(null, { status: 204 });
  }
  return new Response('{}', { status: 405 });
}

const server = createBrowserService();
let base;

before(async () => {
  process.env.BROWSER_WORKSPACE_ORIGINS = ORIGIN;
  process.env.AI_CREDENTIAL_KEY = randomBytes(32).toString('base64');
  delete process.env.HYPERBROWSER_API_KEY;
  globalThis.fetch = fakeFetch;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  globalThis.fetch = originalFetch;
  restoreEnv('BROWSER_WORKSPACE_ORIGINS', originalOrigins);
  restoreEnv('AI_CREDENTIAL_KEY', originalCredKey);
  restoreEnv('HYPERBROWSER_API_KEY', originalHyper);
  await new Promise((resolve) => server.close(resolve));
});

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeEach(() => {
  resetFakes();
  process.env.AI_CREDENTIAL_KEY = randomBytes(32).toString('base64');
});

function call(path, { user = 'a', method = 'GET', body, origin = ORIGIN, anon = ANON } = {}) {
  const token = user === 'a' ? 'token-a' : user === 'b' ? 'token-b' : user;
  const headers = { origin, 'content-type': 'application/json' };
  if (user) {
    headers.authorization = `Bearer ${token}`;
    headers['x-supabase-project'] = PROJECT;
    headers['x-supabase-anon-key'] = anon;
  }
  return fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

const saveSlot1 = (overrides = {}, user = 'a') => call('/api/ai/slots/1', {
  method: 'PUT', user, body: { provider: 'groq', model: 'openai/gpt-oss-120b', apiKey: KEY_A, ...overrides },
});

test('AI routes require a verified signed-in user and an allowed origin', async () => {
  assert.equal((await call('/api/ai/slots', { user: null })).status, 401);
  assert.equal((await call('/api/ai/slots', { user: 'bogus-token' })).status, 401);
  assert.equal((await call('/api/ai/slots', { origin: 'https://attacker.example' })).status, 403);
  assert.equal((await call('/api/ai/slots', { user: 'a', anon: 'wrong-anon' })).status, 401);
});

test('saving a key returns only a masked suffix and stores ciphertext, never the key', async () => {
  const saved = await saveSlot1();
  assert.equal(saved.status, 200);
  const text = await saved.text();
  assert.doesNotMatch(text, /gsk_/);
  const parsed = JSON.parse(text);
  assert.equal(parsed.keyMasked, '••••1111');
  assert.equal(parsed.configured, true);

  const stored = db.get('user-a:1');
  assert.ok(stored.key_ciphertext && stored.key_iv && stored.key_tag);
  assert.doesNotMatch(JSON.stringify(stored), /gsk_AAAA/);
  assert.equal(decryptKey(stored, { userId: 'user-a', slot: 1 }, loadCredentialKey()), KEY_A);
});

test('listing shows four slots with masked metadata and no secret material', async () => {
  await saveSlot1();
  const listed = await call('/api/ai/slots');
  const text = await listed.text();
  const body = JSON.parse(text);
  assert.equal(body.slots.length, 4);
  assert.equal(body.slots[0].configured, true);
  assert.equal(body.slots[0].keyMasked, '••••1111');
  assert.equal(body.slots[1].configured, false);
  assert.doesNotMatch(text, /ciphertext|key_iv|key_tag|gsk_/);
});

test('ownership isolation: another user cannot see or use a slot', async () => {
  await saveSlot1();
  const otherList = JSON.parse(await (await call('/api/ai/slots', { user: 'b' })).text());
  assert.equal(otherList.slots[0].configured, false);

  const otherChat = await call('/api/ai/groq/chat?slot=1', { user: 'b', method: 'POST', body: { model: 'openai/gpt-oss-120b', messages: [] } });
  assert.equal(otherChat.status, 409);
  assert.equal(groqCalls.length, 0);
});

test('a ciphertext copied to another account fails closed', async () => {
  await saveSlot1();
  const copied = { ...db.get('user-a:1'), user_id: 'user-b' };
  db.set('user-b:1', copied);
  const res = await call('/api/ai/groq/chat?slot=1', { user: 'b', method: 'POST', body: { model: 'openai/gpt-oss-120b', messages: [] } });
  assert.equal(res.status, 500);
  assert.equal((await res.json()).code, 'decrypt_failed');
  assert.equal(groqCalls.length, 0);
});

test('chat proxy adds the decrypted key on the server and streams the reply through', async () => {
  await saveSlot1();
  const res = await call('/api/ai/groq/chat?slot=1', {
    method: 'POST', body: { model: 'openai/gpt-oss-120b', messages: [{ role: 'user', content: 'hello' }], stream: true },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(await res.text(), /data: \[DONE\]/);
  assert.equal(groqCalls.length, 1);
  assert.equal(groqCalls[0].auth, `Bearer ${KEY_A}`);
  assert.equal(groqCalls[0].body.model, 'openai/gpt-oss-120b');
});

test('the model allowlist is enforced; vision and unknown models are checked before any upstream call', async () => {
  await saveSlot1();
  const vision = await call('/api/ai/groq/chat?slot=1', { method: 'POST', body: { model: 'qwen/qwen3.8-27b', messages: [] } });
  assert.equal(vision.status, 200);
  assert.equal(groqCalls.at(-1).body.model, 'qwen/qwen3.8-27b');

  const unknown = await call('/api/ai/groq/chat?slot=1', { method: 'POST', body: { model: 'some/other-model', messages: [] } });
  assert.equal(unknown.status, 400);
  assert.equal(groqCalls.length, 1);
});

test('the slot text model is what a text request uses', () => {
  const row = { provider: 'groq', model: 'openai/gpt-oss-120b' };
  assert.equal(pickChatModel('openai/gpt-oss-120b', row), 'openai/gpt-oss-120b');
  assert.equal(pickChatModel('qwen/qwen3.8-27b', row), 'qwen/qwen3.8-27b');
  assert.throws(() => pickChatModel('x/y', row), { status: 400 });
});

test('fail closed: without a server credential key nothing is saved and the key never leaves', async () => {
  delete process.env.AI_CREDENTIAL_KEY;
  const res = await saveSlot1();
  assert.equal(res.status, 503);
  assert.equal(db.size, 0);
  const listed = await call('/api/ai/slots');
  assert.equal(listed.status, 200);
  process.env.AI_CREDENTIAL_KEY = randomBytes(32).toString('base64');
});

test('a malformed credential key is rejected rather than used', () => {
  process.env.AI_CREDENTIAL_KEY = 'too-short';
  assert.throws(() => loadCredentialKey(), { status: 503 });
  process.env.AI_CREDENTIAL_KEY = randomBytes(32).toString('base64');
});

test('an upstream error that echoes the key is redacted before it reaches the browser', async () => {
  await saveSlot1();
  groqMode = 'unauthorized';
  const res = await call('/api/ai/groq/chat?slot=1', { method: 'POST', body: { model: 'openai/gpt-oss-120b', messages: [] } });
  assert.equal(res.status, 401);
  const text = await res.text();
  assert.doesNotMatch(text, /gsk_AAAA/);
  assert.match(text, /\[redacted\]/);
});

test('invalid input is refused: bad key format, unknown provider, bad slot, model-only update without a key', async () => {
  assert.equal((await saveSlot1({ apiKey: 'not-a-key' })).status, 400);
  assert.equal((await saveSlot1({ provider: 'nope' })).status, 400);
  assert.equal((await call('/api/ai/slots/5', { method: 'PUT', body: { provider: 'groq', model: 'openai/gpt-oss-120b' } })).status, 400);
  assert.equal((await call('/api/ai/slots/1', { method: 'PUT', body: { provider: 'groq', model: 'openai/gpt-oss-120b' } })).status, 409);
  assert.equal(db.size, 0);
});

test('a model change keeps the saved key and does not require re-entry', async () => {
  await saveSlot1();
  const res = await call('/api/ai/slots/1', { method: 'PUT', body: { provider: 'groq', model: 'openai/gpt-oss-120b' } });
  assert.equal(res.status, 200);
  assert.equal(db.get('user-a:1').key_last4, '1111');
});

test('deleting a slot removes it and its chats stop working', async () => {
  await saveSlot1();
  const res = await call('/api/ai/slots/1', { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.equal(db.size, 0);
  assert.equal((await call('/api/ai/groq/chat?slot=1', { method: 'POST', body: { model: 'openai/gpt-oss-120b', messages: [] } })).status, 409);
});

test('storage failure is reported honestly and nothing is claimed as saved', async () => {
  storageFail = true;
  const res = await saveSlot1();
  assert.equal(res.status, 502);
  assert.equal(db.size, 0);
});

test('encryption round trip binds the ciphertext to its user and slot', () => {
  const key = randomBytes(32);
  const sealed = encryptKey(KEY_B, { userId: 'u1', slot: 2 }, key);
  assert.equal(decryptKey(sealed, { userId: 'u1', slot: 2 }, key), KEY_B);
  assert.throws(() => decryptKey(sealed, { userId: 'u1', slot: 3 }, key), { status: 500 });
  assert.throws(() => decryptKey(sealed, { userId: 'u2', slot: 2 }, key), { status: 500 });
});
