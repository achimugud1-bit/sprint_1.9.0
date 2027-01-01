// Pure rules: routing choices, failure classification, retry hints, usage summaries, limits, cooldowns, and
// stream usage reading. No network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROVIDERS, classifyFailure, describeRejections, modelForRoute, planRoute, requiredCapabilities, retryAfterSec } from './ai-routing.mjs';
import {
  checkDailyLimits, createCooldownStore, createInFlightCounter, createUsageScanner, estimateCostUsd, extractUsage, summarizeDay, utcDayStart,
} from './ai-usage.mjs';

const NOW = Date.UTC(2026, 11, 24, 10, 0, 0);
const textBody = { model: 'openai/gpt-oss-120b', messages: [{ role: 'user', content: 'hi' }] };
const visionBody = { model: 'qwen/qwen3.8-27b', messages: [{ role: 'user', content: [{ type: 'text', text: 'see' }, { type: 'image_url', image_url: { url: 'data:x' } }] }] };
const searchBody = { ...textBody, tools: [{ type: 'browser_search' }] };
const groqSlot = (slot, model = 'openai/gpt-oss-120b') => ({ slot, configured: true, provider: 'groq', model });
const emptySlot = (slot) => ({ slot, configured: false, provider: null, model: null });

test('requirements come from content and from a claimed vision model, never from anything else', () => {
  assert.deepEqual(requiredCapabilities(textBody), { vision: false, tools: false, browserSearch: false });
  assert.equal(requiredCapabilities(visionBody).vision, true);
  assert.equal(requiredCapabilities({ model: 'qwen/qwen3.8-27b', messages: [] }).vision, true);
  assert.equal(requiredCapabilities(searchBody).browserSearch, true);
});

test('vision requests use the vision model; browser search cannot be combined with images', () => {
  assert.deepEqual(modelForRoute(PROVIDERS.groq, requiredCapabilities(visionBody), 'openai/gpt-oss-120b'), { model: 'qwen/qwen3.8-27b' });
  const reason = modelForRoute(PROVIDERS.groq, requiredCapabilities({ ...visionBody, tools: [{ type: 'browser_search' }] }), 'openai/gpt-oss-120b');
  assert.match(reason.reason, /browser search cannot be used with images/);
});

test('a text request uses the slot model, and only models that support the needed tools', () => {
  assert.deepEqual(modelForRoute(PROVIDERS.groq, requiredCapabilities(textBody), 'openai/gpt-oss-120b'), { model: 'openai/gpt-oss-120b' });
  assert.match(modelForRoute(PROVIDERS.groq, requiredCapabilities(textBody), 'x/unknown').reason, /not available/);
  assert.match(modelForRoute(PROVIDERS.groq, requiredCapabilities(searchBody), 'x/unknown').reason, /not available/);
});

test('slots are tried in number order and each candidate is labelled', () => {
  const plan = planRoute({ slots: [groqSlot(3), emptySlot(1), groqSlot(2)], body: textBody, now: NOW });
  assert.deepEqual(plan.candidates.map((c) => c.slot), [2, 3]);
  assert.match(plan.candidates[0].reason, /primary/);
});

test('a provider that failed earlier in the request is excluded (no second key on the same provider)', () => {
  const plan = planRoute({ slots: [groqSlot(1), groqSlot(2)], body: textBody, now: NOW, exclude: ['groq'] });
  assert.equal(plan.candidates.length, 0);
  assert.match(plan.rejected[0].reason, /earlier attempt/);
});

test('a provider in cooldown is skipped for every slot that uses it', () => {
  const until = NOW + 60_000;
  const plan = planRoute({ slots: [groqSlot(1), groqSlot(2)], body: textBody, now: NOW, cooldownUntil: () => until });
  assert.equal(plan.candidates.length, 0);
  assert.ok(plan.rejected.every((r) => r.kind === 'cooldown' && r.until === until));
});

test('an unimplemented provider is never a candidate', () => {
  const plan = planRoute({ slots: [{ slot: 1, configured: true, provider: 'openai', model: 'gpt' }], body: textBody, now: NOW });
  assert.equal(plan.candidates.length, 0);
  assert.equal(plan.rejected[0].kind, 'unsupported');
});

test('the fallback candidate comes from a different provider only when one exists', () => {
  const other = { groq: PROVIDERS.groq, other: { ...PROVIDERS.groq, id: 'other', label: 'Other', textModels: ['o/m'], visionModels: [], browserSearchModels: [], pricing: {} } };
  const plan = planRoute({ slots: [groqSlot(1), { slot: 2, configured: true, provider: 'other', model: 'o/m' }], body: textBody, providers: other, now: NOW, exclude: ['groq'] });
  assert.deepEqual(plan.candidates.map((c) => [c.slot, c.provider]), [[2, 'other']]);
});

test('failure classes: auth, rate limit, outage, invalid model, timeout, network, aborted', () => {
  assert.equal(classifyFailure({ status: 401 }).kind, 'auth');
  assert.equal(classifyFailure({ status: 403 }).kind, 'auth');
  assert.equal(classifyFailure({ status: 500 }).kind, 'outage');
  assert.equal(classifyFailure({ status: 503 }).kind, 'outage');
  assert.equal(classifyFailure({ status: 408 }).kind, 'timeout');
  assert.equal(classifyFailure({ status: 400, bodyText: 'The model `x/y` does not exist' }).kind, 'invalid_model');
  assert.equal(classifyFailure({ status: 400, bodyText: 'bad parameter' }).kind, 'request');
  assert.equal(classifyFailure({ error: Object.assign(new Error('t'), { name: 'TimeoutError' }) }).kind, 'timeout');
  assert.equal(classifyFailure({ error: Object.assign(new Error('a'), { name: 'AbortError' }) }).kind, 'aborted');
  assert.equal(classifyFailure({ error: new TypeError('fetch failed') }).kind, 'network');
});

test('a rate limit never allows fallback, and it carries the provider wait', () => {
  const failure = classifyFailure({ status: 429, headers: { 'retry-after': '12' } });
  assert.equal(failure.kind, 'rate_limit');
  assert.equal(failure.fallbackEligible, false);
  assert.equal(failure.cooldownSec, 12);
  assert.equal(classifyFailure({ status: 429 }).cooldownSec, 60, 'default wait when the provider gives none');
});

test('retry hints: retry-after seconds, reset headers, and "try again in" text; capped', () => {
  assert.equal(retryAfterSec({ 'retry-after': '2' }), 2);
  assert.equal(retryAfterSec({ 'x-ratelimit-reset-requests': '2m59.56s', 'x-ratelimit-reset-tokens': '7.66s' }), 179.56);
  assert.equal(retryAfterSec({}, 'Please try again in 300ms.'), 0.3);
  assert.equal(retryAfterSec({}, 'try again in 2m3s'), 123);
  assert.equal(retryAfterSec({}, 'no hint'), null);
  assert.equal(retryAfterSec({ 'retry-after': '999999' }), 3600);
});

test('describeRejections explains every skipped slot in plain words', () => {
  assert.match(describeRejections([{ slot: 1, provider: 'groq', reason: 'cooling down' }]), /Slot 1 \(groq\): cooling down/);
  assert.match(describeRejections([]), /No slot is configured/);
});

test('usage is read only from provider reports, in both reply shapes', () => {
  assert.deepEqual(extractUsage({ usage: { prompt_tokens: 5, completion_tokens: 2 } }), { prompt: 5, completion: 2 });
  assert.deepEqual(extractUsage({ x_groq: { usage: { prompt_tokens: 9, completion_tokens: 1 } } }), { prompt: 9, completion: 1 });
  assert.equal(extractUsage({ choices: [] }), null);
  assert.equal(extractUsage({ usage: { prompt_tokens: 'x', completion_tokens: 1 } }), null);
});

test('the stream scanner forwards bytes unchanged and reads the final usage across split chunks', async () => {
  const text = 'data: {"choices":[{"delta":{"content":"a"}}]}\n\n'
    + 'data: {"choices":[],"x_groq":{"usage":{"prompt_tokens":40,"completion_tokens":7}}}\n\ndata: [DONE]\n\n';
  const bytes = new TextEncoder().encode(text);
  const scanner = createUsageScanner();
  const source = new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 9) controller.enqueue(bytes.slice(i, i + 9));
      controller.close();
    },
  });
  const out = [];
  const reader = source.pipeThrough(scanner.transform).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    out.push(...value);
  }
  assert.equal(new TextDecoder().decode(Uint8Array.from(out)), text);
  assert.deepEqual(scanner.result(), { prompt: 40, completion: 7 });
});

test('a stream without provider counts reports none, never an estimate', async () => {
  const scanner = createUsageScanner();
  const bytes = new TextEncoder().encode('data: {"choices":[]}\n\ndata: [DONE]\n\n');
  const source = new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } });
  for await (const _ of source.pipeThrough(scanner.transform)) { /* drain */ }
  assert.equal(scanner.result(), null);
});

test('cost is an estimate from provider counts at list price, and unknown models have no cost', () => {
  const cost = estimateCostUsd(PROVIDERS.groq, 'openai/gpt-oss-120b', { prompt: 120, completion: 30 });
  assert.equal(cost, Math.round(((120 * 0.33) + (30 * 0.71)) / 1e6 * 1e6) / 1e6);
  assert.equal(estimateCostUsd(PROVIDERS.groq, 'unknown/model', { prompt: 1, completion: 1 }), null);
  assert.equal(estimateCostUsd(PROVIDERS.groq, 'openai/gpt-oss-120b', null), null);
});

const row = (over) => ({ outcome: 'ok', provider: 'groq', model: 'openai/gpt-oss-120b', slot: 1, fallback_from: null, token_source: 'provider', prompt_tokens: 100, completion_tokens: 10, estimated_cost_usd: 0.0001, created_at: new Date(NOW - 1000).toISOString(), ...over });

test('the day summary separates requests, failures, fallbacks, blocks, reported tokens and estimates', () => {
  const rows = [
    row(),
    row({ outcome: 'outage', prompt_tokens: null, completion_tokens: null, token_source: 'none', estimated_cost_usd: null }),
    row({ outcome: 'ok', fallback_from: 'groq', provider: 'other', token_source: 'none', prompt_tokens: null, completion_tokens: null, estimated_cost_usd: null }),
    row({ outcome: 'blocked_limit', prompt_tokens: null, completion_tokens: null, estimated_cost_usd: null }),
    row({ created_at: new Date(utcDayStart(NOW) - 1000).toISOString() }),
  ];
  const summary = summarizeDay(rows, null, NOW);
  assert.equal(summary.requests, 3, 'blocked and yesterday rows are excluded');
  assert.equal(summary.okRequests, 2);
  assert.equal(summary.failures, 1);
  assert.equal(summary.fallbacks, 1);
  assert.equal(summary.blocked, 1);
  assert.equal(summary.tokens.promptReported, 100);
  assert.equal(summary.tokens.unreportedReplies, 1);
  assert.equal(summary.estimatedCostUsd, 0.0001);
});

test('limits: warnings at 80 percent, and a request is refused at the limit before it is sent', () => {
  const rows = Array.from({ length: 8 }, () => row());
  const near = summarizeDay(rows, { daily_requests: 10, daily_cost_usd: null }, NOW);
  assert.match(near.warnings[0], /8 of 10 daily requests used/);
  assert.equal(checkDailyLimits(near, 0, NOW).ok, true);
  assert.equal(checkDailyLimits(near, 2, NOW).ok, false, 'requests already in flight count toward the limit');
  const full = summarizeDay(rows.concat(row()), { daily_requests: 9, daily_cost_usd: null }, NOW);
  const gate = checkDailyLimits(full, 0, NOW);
  assert.equal(gate.ok, false);
  assert.match(gate.message, /Daily request limit reached/);
  assert.ok(gate.retryAfterSec > 0 && gate.retryAfterSec <= 86400);
});

test('cost limit uses only priced replies and says it is an estimate', () => {
  const summary = summarizeDay([row({ estimated_cost_usd: 0.5 })], { daily_requests: null, daily_cost_usd: 0.5 }, NOW);
  const gate = checkDailyLimits(summary, 0, NOW);
  assert.equal(gate.ok, false);
  assert.match(gate.message, /list prices and provider-reported tokens/);
});

test('cooldowns expire on the clock and are kept per user and per provider', () => {
  let now = NOW;
  const store = createCooldownStore(() => now);
  store.set('u1', 'groq', 10, 'rate_limit');
  assert.equal(store.until('u1', 'groq'), NOW + 10_000);
  assert.equal(store.until('u2', 'groq'), 0, 'another user is not affected');
  assert.equal(store.until('u1', 'other'), 0, 'another provider is not affected');
  now = NOW + 11_000;
  assert.equal(store.until('u1', 'groq'), 0);
  assert.deepEqual(store.list('u1', ['groq']), []);
});

test('in-flight counts rise and fall per user', () => {
  const counter = createInFlightCounter();
  counter.begin('u1'); counter.begin('u1'); counter.begin('u2');
  assert.equal(counter.count('u1'), 2);
  counter.end('u1');
  assert.equal(counter.count('u1'), 1);
  counter.end('u1'); counter.end('u1');
  assert.equal(counter.count('u1'), 0);
});
