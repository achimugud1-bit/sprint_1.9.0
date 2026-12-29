// End-to-end routing through the real chat route: failover, cooldowns, no same-provider retries, usage records.
// A second provider ("other") is injected for these tests only; the app does not offer it.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { PROVIDERS } from './ai-routing.mjs';
import { handleAiRoute, resetAiRuntimeStateForTests } from './ai-slots.mjs';
import { createCooldownStore, createInFlightCounter } from './ai-usage.mjs';
import { ANON, PROJECT, createSupabaseFake, createUpstream, jsonReply, okStream } from './test-fakes.mjs';

const ORIGIN = 'https://app.example.test';
const KEY_GROQ_1 = 'gsk_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1111';
const KEY_GROQ_2 = 'gsk_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC3333';
const KEY_OTHER = 'other-key-ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ9999';
const OTHER = {
  ...PROVIDERS.groq,
  id: 'other',
  label: 'Other',
  chatUrl: 'https://other.example.test/v1/chat/completions',
  textModels: Object.freeze(['other/model-a']),
  visionModels: Object.freeze([]),
  browserSearchModels: Object.freeze([]),
  pricing: Object.freeze({ 'other/model-a': Object.freeze({ inputPerMTok: 1, outputPerMTok: 2 }) }),
  keyPattern: /.+/,
};
const PROVIDERS_UNDER_TEST = { groq: PROVIDERS.groq, other: OTHER };

let supa;
let groq;
let other;
let clock;
let cooldowns;
let inFlight;
const originalFetch = globalThis.fetch;
let server;
let base;

const send = (res, status, value, origin) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': origin });
  res.end(JSON.stringify(value));
};

before(async () => {
  server = createServer((req, res) => handleAiRoute(req, res, ORIGIN, {
    authenticate: async (request) => {
      const token = (request.headers.authorization ?? '').replace(/^Bearer /, '');
      const user = supa.userFor(new Headers({ authorization: `Bearer ${token}` }));
      if (!user) throw Object.assign(new Error('no session'), { status: 401 });
      return { userId: user, origin: PROJECT };
    },
    send,
    providers: PROVIDERS_UNDER_TEST,
    env: { AI_CREDENTIAL_KEY: process.env.AI_CREDENTIAL_KEY },
    now: () => clock,
    cooldowns,
    inFlight,
    fetchImpl: (input, init) => globalThis.fetch(input, init),
  }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  process.env.AI_CREDENTIAL_KEY = randomBytes(32).toString('base64');
  supa = createSupabaseFake();
  groq = createUpstream('api.groq.com');
  other = createUpstream('other.example.test');
  groq.setResponder(() => okStream());
  other.setResponder(() => okStream({ usage: { prompt_tokens: 50, completion_tokens: 10 }, model: 'other/model-a' }));
  globalThis.fetch = (input, init) => supa.handle(input, init) ?? groq.handle(String(input), init) ?? other.handle(String(input), init) ?? originalFetch(input, init);
  clock = Date.UTC(2026, 11, 24, 10, 0, 0);
  // Each test gets its own cooldown store on the same injected clock as the route.
  cooldowns = createCooldownStore(() => clock);
  inFlight = createInFlightCounter();
  resetAiRuntimeStateForTests();
});

const body = { model: 'openai/gpt-oss-120b', messages: [{ role: 'user', content: 'hello there' }], stream: true };

async function call(path, { method = 'GET', payload, user = 'a' } = {}) {
  const token = user === 'a' ? 'token-a' : 'token-b';
  return fetch(`${base}${path}`, {
    method,
    headers: { origin: ORIGIN, authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-supabase-project': PROJECT, 'x-supabase-anon-key': ANON },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

// Stores a row the way the Phase 5 save route does, but without going through HTTP.
async function seed(slot, provider, key, model = 'openai/gpt-oss-120b') {
  const { encryptKey } = await import('./ai-slots.mjs');
  const sealed = encryptKey(key, { userId: 'user-a', slot }, Buffer.from(process.env.AI_CREDENTIAL_KEY, 'base64'));
  supa.state.tables.ai_provider_slots.set(`user-a:${slot}`, {
    user_id: 'user-a', slot, provider, model, ...sealed, key_last4: key.slice(-4), updated_at: new Date(clock).toISOString(),
  });
}

const events = () => supa.state.tables.ai_usage_events;
const allUpstream = () => [...groq.calls, ...other.calls];
const everyKeyCall = () => allUpstream().map((c) => c.auth).join(' ');

test('outage on Groq falls over to a different provider before any output, and both attempts are recorded', async () => {
  await seed(1, 'groq', KEY_GROQ_1);
  await seed(2, 'other', KEY_OTHER, 'other/model-a');
  groq.setResponder(() => jsonReply({ error: { message: 'Service unavailable' } }, 503));
  const res = await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /data: \[DONE\]/);
  assert.equal(groq.calls.length, 1);
  assert.equal(other.calls.length, 1);
  assert.equal(other.calls[0].body.model, 'other/model-a', 'the fallback uses its own slot model');
  const outcomes = events().map((e) => [e.provider, e.outcome, e.fallback_from ?? null]);
  assert.deepEqual(outcomes, [['groq', 'outage', null], ['other', 'ok', 'groq']]);
  assert.equal(events()[1].token_source, 'provider');
  assert.ok(events()[1].estimated_cost_usd > 0);
});

test('a second key on the SAME provider is never tried after a failure (no quota workaround)', async () => {
  await seed(1, 'groq', KEY_GROQ_1);
  await seed(2, 'groq', KEY_GROQ_2);
  groq.setResponder(() => jsonReply({ error: { message: 'Service unavailable' } }, 503));
  const res = await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body });
  assert.equal(res.status, 503);
  const text = await res.text();
  assert.match(text, /No other configured slot on a different provider/);
  assert.equal(groq.calls.length, 1, 'exactly one upstream call');
  assert.doesNotMatch(everyKeyCall(), /CCCC/, 'the second Groq key is never used');
});

test('a rate limit is never routed to another provider, and a Groq-only setup reports the cooldown without calling Groq again', async () => {
  await seed(1, 'groq', KEY_GROQ_1);
  groq.setResponder(() => jsonReply({ error: { message: 'Rate limit reached' } }, 429, { 'retry-after': '5' }));
  const first = await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body });
  assert.equal(first.status, 429);
  assert.equal(first.headers.get('retry-after'), '5', 'the provider wait is passed on');
  const second = await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body });
  assert.equal(second.status, 429);
  assert.equal((await second.json()).code, 'cooldown');
  assert.equal(groq.calls.length, 1, 'no request is sent to a provider that is cooling down');
  assert.ok(Number(second.headers.get('retry-after')) >= 1);
  assert.equal(events().filter((e) => e.outcome === 'blocked_cooldown').length, 1);
});

test('after a rate limit on Groq, a request goes to a compatible slot on another provider; Groq is not retried', async () => {
  await seed(1, 'groq', KEY_GROQ_1);
  await seed(2, 'other', KEY_OTHER, 'other/model-a');
  groq.setResponder(() => jsonReply({ error: { message: 'Rate limit reached' } }, 429, { 'retry-after': '5' }));
  const first = await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body });
  assert.equal(first.status, 429, 'the failing request itself is not moved to another provider');
  assert.equal(other.calls.length, 0);
  const second = await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body });
  assert.equal(second.status, 200);
  assert.equal(groq.calls.length, 1, 'Groq is not called while it is cooling down');
  assert.equal(other.calls.length, 1);
  assert.match(other.calls[0].auth, /other-key/, 'the fallback uses its own provider key');
  assert.doesNotMatch(other.calls.map((c) => c.auth).join(' '), /1111/, 'the Groq key is never sent to another provider');
});

test('the cooldown ends when the provider wait has passed, and the route works again', async () => {
  await seed(1, 'groq', KEY_GROQ_1);
  groq.setResponder(() => jsonReply({ error: { message: 'Rate limit' } }, 429, { 'retry-after': '5' }));
  await (await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body })).text();
  clock += 6_000;
  groq.setResponder(() => okStream());
  const res = await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /\[DONE\]/);
  assert.equal(groq.calls.length, 2);
});

test('after an outage the failing provider is not hit again for a short cooldown; the fallback answers directly', async () => {
  await seed(1, 'groq', KEY_GROQ_1);
  await seed(2, 'other', KEY_OTHER, 'other/model-a');
  groq.setResponder(() => jsonReply({ error: { message: 'Service unavailable' } }, 503));
  await (await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body })).text();
  assert.equal(groq.calls.length, 1);
  const again = await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body });
  assert.equal(again.status, 200);
  assert.equal(groq.calls.length, 1, 'Groq is not called while it is cooling down');
  assert.equal(other.calls.length, 2);
});

test('an invalid model on Groq falls over to another provider; an auth error does not', async () => {
  await seed(1, 'groq', KEY_GROQ_1);
  await seed(2, 'other', KEY_OTHER, 'other/model-a');
  groq.setResponder(() => jsonReply({ error: { message: 'The model openai/gpt-oss-120b does not exist' } }, 400));
  assert.equal((await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body })).status, 200);
  assert.equal(other.calls.length, 1);

  supa = createSupabaseFake();
  await seed(1, 'groq', KEY_GROQ_1);
  await seed(2, 'other', KEY_OTHER, 'other/model-a');
  resetAiRuntimeStateForTests();
  groq.calls.length = 0; other.calls.length = 0;
  groq.setResponder(() => jsonReply({ error: { message: 'Invalid API Key' } }, 401));
  const res = await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body });
  assert.equal(res.status, 401);
  assert.equal(other.calls.length, 0, 'a bad key is not replaced by another provider');
});

test('a timeout and a network failure both fall over, each once', async () => {
  await seed(1, 'groq', KEY_GROQ_1);
  await seed(2, 'other', KEY_OTHER, 'other/model-a');
  groq.setResponder(() => Promise.reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' })));
  assert.equal((await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body })).status, 200);
  assert.deepEqual(events().map((e) => e.outcome), ['timeout', 'ok']);

  supa = createSupabaseFake();
  await seed(1, 'groq', KEY_GROQ_1);
  await seed(2, 'other', KEY_OTHER, 'other/model-a');
  resetAiRuntimeStateForTests();
  groq.calls.length = 0; other.calls.length = 0;
  cooldowns = createCooldownStore(() => clock);
  groq.setResponder(() => Promise.reject(new TypeError('fetch failed')));
  assert.equal((await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body })).status, 200);
  assert.equal(groq.calls.length, 1, 'the network failure is tried once on Groq');
});

test('a request with images is never routed to a provider without a vision model', async () => {
  await seed(1, 'groq', KEY_GROQ_1);
  await seed(2, 'other', KEY_OTHER, 'other/model-a');
  groq.setResponder(() => jsonReply({ error: { message: 'Service unavailable' } }, 503));
  const vision = { model: 'qwen/qwen3.8-27b', messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:x' } }] }] };
  const res = await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: vision });
  assert.equal(res.status, 503, 'the other provider has no vision model, so there is no fallback');
  assert.equal(other.calls.length, 0);
});

test('usage records hold no prompt text and no key material, across successes and failures', async () => {
  await seed(1, 'groq', KEY_GROQ_1);
  await seed(2, 'other', KEY_OTHER, 'other/model-a');
  groq.setResponder(() => jsonReply({ error: { message: `bad ${KEY_GROQ_1}` } }, 500));
  await (await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body })).text();
  const stored = JSON.stringify(events());
  assert.doesNotMatch(stored, /hello there|gsk_|other-key|KEY/);
});

test('the usage summary shows fallbacks, failures and cooldowns for the signed-in user only', async () => {
  await seed(1, 'groq', KEY_GROQ_1);
  await seed(2, 'other', KEY_OTHER, 'other/model-a');
  groq.setResponder(() => jsonReply({ error: { message: 'Service unavailable' } }, 503));
  await (await call('/api/ai/groq/chat?slot=1', { method: 'POST', payload: body })).text();
  const summary = await (await call('/api/ai/usage')).json();
  assert.equal(summary.requests, 2);
  assert.equal(summary.failures, 1);
  assert.equal(summary.fallbacks, 1);
  assert.equal(summary.tokens.promptReported, 50);
  assert.ok(summary.estimatedCostUsd > 0);
  assert.equal(summary.cooldowns.length, 1);
  assert.equal(summary.cooldowns[0].provider, 'groq');
  assert.equal(summary.recent[0].fallbackFrom, 'groq');
  const otherUser = await (await call('/api/ai/usage', { user: 'b' })).json();
  assert.equal(otherUser.requests, 0);
  assert.equal(otherUser.cooldowns.length, 0);
});
