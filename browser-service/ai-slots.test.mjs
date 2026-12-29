// AI provider slots through the real HTTP server. Supabase auth and tables (row-level security emulated) and the
// Groq endpoint are faked on globalThis.fetch. Covers the Phase 5 rules plus Phase 6 usage records and limits.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { createBrowserService } from './server.mjs';
import { decryptKey, encryptKey, loadCredentialKey, pickChatModel, resetAiRuntimeStateForTests } from './ai-slots.mjs';
import { ANON, PROJECT, createSupabaseFake, createUpstream, jsonReply, okStream } from './test-fakes.mjs';

const ORIGIN = 'https://app.example.test';
const KEY_A = 'gsk_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1111';
const KEY_B = 'gsk_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2222';
const originalFetch = globalThis.fetch;
const originalOrigins = process.env.BROWSER_WORKSPACE_ORIGINS;
const originalCredKey = process.env.AI_CREDENTIAL_KEY;
const originalHyper = process.env.HYPERBROWSER_API_KEY;

let supa;
let groq;
const server = createBrowserService();
let base;

before(async () => {
  process.env.BROWSER_WORKSPACE_ORIGINS = ORIGIN;
  delete process.env.HYPERBROWSER_API_KEY;
  globalThis.fetch = (input, init) => {
    const handled = supa.handle(input, init);
    if (handled) return handled;
    const upstream = groq.handle(typeof input === 'string' ? input : input.url, init);
    if (upstream) return upstream;
    return originalFetch(input, init);
  };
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
  supa = createSupabaseFake();
  groq = createUpstream('api.groq.com');
  groq.setResponder(() => okStream());
  process.env.AI_CREDENTIAL_KEY = randomBytes(32).toString('base64');
  resetAiRuntimeStateForTests();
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
const chat = (user = 'a', body = { model: 'openai/gpt-oss-120b', messages: [{ role: 'user', content: 'hello' }], stream: true }) =>
  call('/api/ai/groq/chat?slot=1', { method: 'POST', user, body });
const rows = (table) => [...(supa.state.tables[table] instanceof Map ? supa.state.tables[table].values() : supa.state.tables[table])];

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

  const stored = supa.state.tables.ai_provider_slots.get('user-a:1');
  assert.ok(stored.key_ciphertext && stored.key_iv && stored.key_tag);
  assert.doesNotMatch(JSON.stringify(stored), /gsk_AAAA/);
  assert.equal(decryptKey(stored, { userId: 'user-a', slot: 1 }, loadCredentialKey()), KEY_A);
});

test('listing shows four slots with masked metadata and no secret material', async () => {
  await saveSlot1();
  const text = await (await call('/api/ai/slots')).text();
  const body = JSON.parse(text);
  assert.equal(body.slots.length, 4);
  assert.equal(body.slots[0].configured, true);
  assert.equal(body.slots[0].keyMasked, '••••1111');
  assert.equal(body.slots[1].configured, false);
  assert.doesNotMatch(text, /ciphertext|key_iv|key_tag|gsk_/);
});

test('ownership isolation: another user cannot see, use or read usage of a slot', async () => {
  await saveSlot1();
  const otherList = JSON.parse(await (await call('/api/ai/slots', { user: 'b' })).text());
  assert.equal(otherList.slots[0].configured, false);

  const otherChat = await chat('b', { model: 'openai/gpt-oss-120b', messages: [] });
  assert.equal(otherChat.status, 409);
  assert.equal(groq.calls.length, 0);

  await chat('a');
  const otherUsage = JSON.parse(await (await call('/api/ai/usage', { user: 'b' })).text());
  assert.equal(otherUsage.requests, 0);
  assert.equal(otherUsage.recent.length, 0);
});

test('a ciphertext copied to another account fails closed', async () => {
  await saveSlot1();
  supa.state.tables.ai_provider_slots.set('user-b:1', { ...supa.state.tables.ai_provider_slots.get('user-a:1'), user_id: 'user-b' });
  const res = await chat('b', { model: 'openai/gpt-oss-120b', messages: [] });
  assert.equal(res.status, 500);
  assert.equal((await res.json()).code, 'decrypt_failed');
  assert.equal(groq.calls.length, 0);
});

test('chat adds the decrypted key on the server and streams the reply through', async () => {
  await saveSlot1();
  const res = await chat();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(await res.text(), /data: \[DONE\]/);
  assert.equal(groq.calls.length, 1);
  assert.equal(groq.calls[0].auth, `Bearer ${KEY_A}`);
  assert.equal(groq.calls[0].body.model, 'openai/gpt-oss-120b');
});

test('the model allowlist is enforced; vision and unknown models are checked before any upstream call', async () => {
  await saveSlot1();
  const vision = await chat('a', { model: 'qwen/qwen3.8-27b', messages: [] });
  assert.equal(vision.status, 200);
  assert.equal(groq.calls.at(-1).body.model, 'qwen/qwen3.8-27b');

  const unknown = await chat('a', { model: 'some/other-model', messages: [] });
  assert.equal(unknown.status, 400);
  assert.equal(groq.calls.length, 1);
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
  assert.equal(supa.state.tables.ai_provider_slots.size, 0);
  assert.equal((await call('/api/ai/slots')).status, 200);
  process.env.AI_CREDENTIAL_KEY = randomBytes(32).toString('base64');
});

test('a malformed credential key is rejected rather than used', () => {
  process.env.AI_CREDENTIAL_KEY = 'too-short';
  assert.throws(() => loadCredentialKey(), { status: 503 });
  process.env.AI_CREDENTIAL_KEY = randomBytes(32).toString('base64');
});

test('an upstream error that echoes the key is redacted before it reaches the browser', async () => {
  await saveSlot1();
  groq.setResponder(() => jsonReply({ error: { message: `Invalid key ${KEY_A}` } }, 401));
  const res = await chat();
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
  assert.equal(supa.state.tables.ai_provider_slots.size, 0);
});

test('a model change keeps the saved key and does not require re-entry', async () => {
  await saveSlot1();
  const res = await call('/api/ai/slots/1', { method: 'PUT', body: { provider: 'groq', model: 'openai/gpt-oss-120b' } });
  assert.equal(res.status, 200);
  assert.equal(supa.state.tables.ai_provider_slots.get('user-a:1').key_last4, '1111');
});

test('deleting a slot removes it and its chats stop working', async () => {
  await saveSlot1();
  const res = await call('/api/ai/slots/1', { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.equal(supa.state.tables.ai_provider_slots.size, 0);
  assert.equal((await chat('a', { model: 'openai/gpt-oss-120b', messages: [] })).status, 409);
});

test('storage failure is reported honestly and nothing is claimed as saved', async () => {
  supa.state.failStorage = true;
  const res = await saveSlot1();
  assert.equal(res.status, 502);
  assert.equal(supa.state.tables.ai_provider_slots.size, 0);
});

test('encryption round trip binds the ciphertext to its user and slot', () => {
  const key = randomBytes(32);
  const sealed = encryptKey(KEY_B, { userId: 'u1', slot: 2 }, key);
  assert.equal(decryptKey(sealed, { userId: 'u1', slot: 2 }, key), KEY_B);
  assert.throws(() => decryptKey(sealed, { userId: 'u1', slot: 3 }, key), { status: 500 });
  assert.throws(() => decryptKey(sealed, { userId: 'u2', slot: 2 }, key), { status: 500 });
});

test('a successful reply records one usage row with provider-reported tokens and no prompt or key', async () => {
  await saveSlot1();
  await (await chat()).text();
  const events = rows('ai_usage_events');
  assert.equal(events.length, 1);
  assert.equal(events[0].outcome, 'ok');
  assert.equal(events[0].token_source, 'provider');
  assert.equal(events[0].prompt_tokens, 120);
  assert.equal(events[0].completion_tokens, 30);
  assert.ok(events[0].estimated_cost_usd > 0);
  const stored = JSON.stringify(events);
  assert.doesNotMatch(stored, /hello|gsk_|KEY/);
});

test('usage summary separates provider-reported tokens from replies without a count', async () => {
  await saveSlot1();
  groq.setResponder(() => new Response('data: {"choices":[{"delta":{"content":"x"}}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  await (await chat()).text();
  const summary = JSON.parse(await (await call('/api/ai/usage')).text());
  assert.equal(summary.requests, 1);
  assert.equal(summary.tokens.reportedReplies, 0);
  assert.equal(summary.tokens.unreportedReplies, 1);
  assert.equal(summary.estimatedCostUsd, null);
  assert.equal(summary.routing.primary.slot, 1);
});

test('a daily request limit blocks the next request before it is sent, with a clear message', async () => {
  await saveSlot1();
  const limit = await call('/api/ai/usage/limits', { method: 'PUT', body: { dailyRequests: 1, dailyCostUsd: null } });
  assert.equal(limit.status, 200);
  assert.equal((await (await chat()).text()).includes('[DONE]'), true);
  const blocked = await chat();
  assert.equal(blocked.status, 429);
  const body = await blocked.json();
  assert.equal(body.code, 'usage_limit');
  assert.match(body.error, /Daily request limit reached/);
  assert.equal(groq.calls.length, 1);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
});

test('a limit set while a stream is running does not cut it off; the next request is blocked', async () => {
  await saveSlot1();
  const encoder = new TextEncoder();
  let controller;
  const upstreamBody = new ReadableStream({ start(c) { controller = c; } });
  const push = (text) => controller.enqueue(encoder.encode(text));
  const finish = () => { push('data: [DONE]\n\n'); controller.close(); };
  groq.setResponder(() => new Response(upstreamBody, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  // Node sends response headers with the first body bytes, so the first chunk is queued before awaiting the response.
  push('data: {"choices":[{"delta":{"content":"partial "}}]}\n\n');
  const running = await chat();
  assert.equal(running.status, 200);
  const reading = running.text();
  const limit = await call('/api/ai/usage/limits', { method: 'PUT', body: { dailyRequests: 1, dailyCostUsd: null } });
  assert.equal(limit.status, 200);
  push('data: {"choices":[{"delta":{"content":"rest"}}]}\n\n');
  finish();
  const text = await reading;
  assert.match(text, /rest/, 'the running stream delivered its later chunk');
  assert.match(text, /\[DONE\]/, 'the running stream was not cut off');
  const blocked = await chat();
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).code, 'usage_limit');
  assert.equal(groq.calls.length, 1, 'the blocked request was never sent');
});

test('a cost limit blocks the next request once the estimated cost reaches it', async () => {
  await saveSlot1();
  // The fake reports token counts, so an estimated cost exists after one reply.
  groq.setResponder(() => new Response('data: {"choices":[{"delta":{"content":"x"}}],"x_groq":{"usage":{"prompt_tokens":1000000,"completion_tokens":1000000}}}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  const limit = await call('/api/ai/usage/limits', { method: 'PUT', body: { dailyRequests: null, dailyCostUsd: 0.01 } });
  assert.equal(limit.status, 200);
  assert.equal((await (await chat()).text()).includes('[DONE]'), true);
  const summary = JSON.parse(await (await call('/api/ai/usage')).text());
  assert.ok(summary.estimatedCostUsd > 0.01, 'cost is estimated from list price');
  assert.equal(summary.tokens.reportedReplies, 1);
  const blocked = await chat();
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).code, 'usage_limit');
  assert.equal(groq.calls.length, 1);
});

test('limit values are validated', async () => {
  assert.equal((await call('/api/ai/usage/limits', { method: 'PUT', body: { dailyRequests: 0 } })).status, 400);
  assert.equal((await call('/api/ai/usage/limits', { method: 'PUT', body: { dailyRequests: 1.5 } })).status, 400);
  assert.equal((await call('/api/ai/usage/limits', { method: 'PUT', body: { dailyCostUsd: -1 } })).status, 400);
});

// --- Credential storage correction: real PostgREST failure shapes, no false success, no key in logs. ---

// Captures console.warn output for a block, so tests can check the service never logs a key or token.
async function captureWarnings(fn) {
  const lines = [];
  const original = console.warn;
  console.warn = (...args) => { lines.push(args.join(' ')); };
  try { await fn(); } finally { console.warn = original; }
  return lines.join('\n');
}

test('a missing ai_provider_slots table is reported as a database setup problem, not a generic failure', async () => {
  supa.state.dropped.add('ai_provider_slots');
  const read = await call('/api/ai/slots');
  assert.equal(read.status, 503);
  assert.equal((await read.json()).code, 'storage_not_ready');
  const save = await saveSlot1();
  assert.equal(save.status, 503);
  const body = await save.text();
  assert.equal(JSON.parse(body).code, 'storage_not_ready');
  assert.match(body, /ai-provider-slots\.sql/);
  assert.doesNotMatch(body, /gsk_AAAA/, 'the key never appears in the response');
  assert.equal(groq.calls.length, 0);
});

test('a database refusal (row-level security or grants) is reported as a storage denial', async () => {
  supa.state.denyAll = true;
  const save = await saveSlot1();
  assert.equal(save.status, 403);
  assert.equal((await save.json()).code, 'storage_denied');
  assert.equal((await call('/api/ai/slots')).status, 403);
  assert.equal(supa.state.tables.ai_provider_slots.size, 0);
});

test('an expired session is reported as sign-in needed, so the browser clears its state', async () => {
  supa.state.expiredJwt = true;
  const res = await call('/api/ai/slots');
  assert.equal(res.status, 401);
  assert.equal((await res.json()).code, 'not_signed_in');
});

test('a save the database does not confirm is never reported as saved', async () => {
  supa.state.silentWrites = true;
  const save = await saveSlot1();
  assert.equal(save.status, 502);
  assert.equal((await save.json()).code, 'storage_failed');
  supa.state.silentWrites = false;
  const slots = await (await call('/api/ai/slots')).json();
  assert.equal(slots.slots[0].configured, false, 'nothing was stored, so nothing is shown as saved');
});

test('a model change the database does not confirm is not reported as saved', async () => {
  await saveSlot1();
  supa.state.silentWrites = true;
  const res = await call('/api/ai/slots/1', { method: 'PUT', body: { provider: 'groq', model: 'openai/gpt-oss-120b' } });
  assert.equal(res.status, 502);
  supa.state.silentWrites = false;
  assert.equal(supa.state.tables.ai_provider_slots.get('user-a:1').key_last4, '1111');
});

test('a failed save never overwrites or loses the key already saved in that slot', async () => {
  await saveSlot1();
  const before = { ...supa.state.tables.ai_provider_slots.get('user-a:1') };
  supa.state.denyAll = true;
  const failed = await saveSlot1({ apiKey: KEY_B });
  assert.equal(failed.status, 403);
  supa.state.denyAll = false;
  assert.deepEqual(supa.state.tables.ai_provider_slots.get('user-a:1'), before, 'the stored row is byte-for-byte unchanged');
  const slots = await (await call('/api/ai/slots')).json();
  assert.equal(slots.slots[0].keyMasked, '••••1111');
  groq.setResponder(() => okStream());
  assert.equal((await chat()).status, 200, 'the earlier key still works for chat');
  assert.equal(groq.calls.at(-1).auth, `Bearer ${KEY_A}`);
});

test('no key or access token appears in a storage error log or response', async () => {
  await saveSlot1();
  supa.state.denyAll = true;
  let res;
  const logged = await captureWarnings(async () => {
    res = await saveSlot1({ apiKey: KEY_B });
  });
  supa.state.denyAll = false;
  const text = await res.text();
  for (const secret of [KEY_A, KEY_B, 'gsk_AAAA', 'gsk_BBBB', 'token-a']) {
    assert.doesNotMatch(logged, new RegExp(secret));
    assert.doesNotMatch(text, new RegExp(secret));
  }
  assert.match(logged, /ai_provider_slots storage call failed: HTTP 403 42501/, 'the log names the failing step and status');
});

test('an unusable encryption key is refused with a log that names the variable but never shows the value', async () => {
  // Contains characters outside base64, so it must be refused even though it has the length of a 32-byte key.
  const bad = `%%${randomBytes(32).toString('base64')}`;
  process.env.AI_CREDENTIAL_KEY = bad;
  let thrown;
  const logged = await captureWarnings(() => {
    try { loadCredentialKey(); } catch (error) { thrown = error; }
  });
  assert.equal(thrown?.status, 503);
  assert.equal(thrown?.code, 'not_configured');
  assert.match(logged, /AI_CREDENTIAL_KEY/);
  assert.equal(logged.includes(bad), false, 'the value is never logged');
  process.env.AI_CREDENTIAL_KEY = randomBytes(32).toString('base64');
});

test('the same configured key reloads after the process state is cleared, so saved keys still decrypt', async () => {
  const configured = process.env.AI_CREDENTIAL_KEY;
  assert.equal((await saveSlot1()).status, 200);
  resetAiRuntimeStateForTests();
  assert.deepEqual(loadCredentialKey(), loadCredentialKey({ AI_CREDENTIAL_KEY: configured }));
  groq.setResponder(() => okStream());
  assert.equal((await chat()).status, 200);
  assert.equal(groq.calls.at(-1).auth, `Bearer ${KEY_A}`);
});

// --- Usage table setup: a missing usage table must not be reported as missing AI keys, and chat must fail closed. ---

test('a missing ai_usage_events table is reported as usage setup, not as saved AI keys, and saved keys still list', async () => {
  supa.state.dropped.add('ai_usage_events');
  await saveSlot1();
  const usage = await call('/api/ai/usage');
  assert.equal(usage.status, 503);
  const usageBody = await usage.json();
  assert.equal(usageBody.code, 'storage_not_ready');
  assert.match(usageBody.error, /AI usage records are not set up/);
  assert.match(usageBody.error, /ai-usage\.sql/);
  assert.doesNotMatch(usageBody.error, /Saved AI keys/);
  const slots = await call('/api/ai/slots');
  assert.equal(slots.status, 200, 'the key list still loads');
  assert.equal((await slots.json()).slots[0].keyMasked, '••••1111');
});

test('chat fails closed when usage cannot be read: nothing is sent to the provider', async () => {
  await saveSlot1();
  supa.state.dropped.add('ai_usage_events');
  const res = await chat();
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, 'usage_unavailable');
  assert.equal(groq.calls.length, 0, 'no provider request is made without a usage check');
});
