// Per-user AI provider slots (Phase 5), with routing, failover, rate-limit cooldowns and usage tracking (Phase 6).
// Keys are encrypted here (AES-256-GCM, server-held key) and stored in ai_provider_slots. Usage rows are stored in
// ai_usage_events and limits in ai_usage_limits. Every database call uses the caller's own access token, so
// row-level security enforces ownership. Keys are never returned to the browser.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { PROVIDERS, classifyFailure, describeRejections, modelForRoute, planRoute, requiredCapabilities } from './ai-routing.mjs';
import {
  checkDailyLimits,
  createCooldownStore,
  createInFlightCounter,
  createUsageScanner,
  estimateCostUsd,
  extractUsage,
  summarizeDay,
} from './ai-usage.mjs';

export { PROVIDERS };
export const SLOT_COUNT = 4;
const MAX_CHAT_BODY_BYTES = 4 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 120_000;
const USAGE_ROW_LIMIT = 5000;
const SLOTS_TABLE = 'ai_provider_slots';
const EVENTS_TABLE = 'ai_usage_events';
const LIMITS_TABLE = 'ai_usage_limits';

export class AiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export function loadCredentialKey(env = process.env) {
  const raw = (env.AI_CREDENTIAL_KEY ?? '').trim();
  const key = raw && BASE64_PATTERN.test(raw) ? Buffer.from(raw, 'base64') : Buffer.alloc(0);
  if (key.length !== 32) {
    // Logs the variable name and the reason only. The value is never logged.
    console.warn(`[ai-slots] AI_CREDENTIAL_KEY is ${raw ? 'not valid base64 for 32 bytes' : 'not set'}; saved AI keys stay unavailable until it is fixed.`);
    throw new AiError(503, 'not_configured', 'Saved AI keys are not available on this server yet.');
  }
  return key;
}

function aad(userId, slot) {
  return Buffer.from(`ai-slot:v1:${userId}:${slot}`, 'utf8');
}

export function encryptKey(plain, { userId, slot }, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(userId, slot));
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return {
    key_ciphertext: ciphertext.toString('base64'),
    key_iv: iv.toString('base64'),
    key_tag: cipher.getAuthTag().toString('base64'),
  };
}

export function decryptKey(row, { userId, slot }, key) {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(row.key_iv, 'base64'));
    decipher.setAAD(aad(userId, slot));
    decipher.setAuthTag(Buffer.from(row.key_tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(row.key_ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new AiError(500, 'decrypt_failed', 'The saved AI key could not be read. Enter it again in Settings.');
  }
}

export function maskedSummary(row) {
  return {
    configured: true,
    provider: row.provider,
    model: row.model,
    keyMasked: `••••${row.key_last4}`,
    updatedAt: row.updated_at ?? null,
  };
}

function emptySlot(slot) {
  return { slot, configured: false, provider: null, model: null, keyMasked: null, updatedAt: null };
}

async function table(identity, name, query, init = {}) {
  const response = await fetch(`${identity.origin}/rest/v1/${name}${query}`, {
    ...init,
    headers: {
      apikey: identity.anonKey,
      authorization: `Bearer ${identity.token}`,
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw await storageFailure(response, name);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

/**
 * Turns a failed PostgREST call into a specific, safe error. PostgREST's `code` is the only detail used: its message
 * and the response headers are not logged or returned, because they can echo request values.
 */
// Each table names the feature it serves and the SQL file that creates it, so the message points at the right setup step.
const TABLE_SETUP = {
  [SLOTS_TABLE]: { feature: 'Saved AI keys', sql: 'supabase/ai-provider-slots.sql' },
  [EVENTS_TABLE]: { feature: 'AI usage records', sql: 'supabase/ai-usage.sql' },
  [LIMITS_TABLE]: { feature: 'AI usage limits', sql: 'supabase/ai-usage.sql' },
};

async function storageFailure(response, name) {
  let code = null;
  try {
    const body = await response.json();
    if (typeof body?.code === 'string' && body.code.length <= 16) code = body.code;
  } catch { /* not JSON */ }
  console.warn(`[ai-slots] ${name} storage call failed: HTTP ${response.status}${code ? ` ${code}` : ''}`);
  const setup = TABLE_SETUP[name] ?? { feature: 'AI data', sql: 'the Phase 5 and Phase 6 SQL files' };
  if (code === 'PGRST205' || code === '42P01' || (response.status === 404 && !code)) {
    return new AiError(503, 'storage_not_ready', `${setup.feature} are not set up in the database yet. The app owner needs to apply ${setup.sql} once.`);
  }
  if (response.status === 401 || code === 'PGRST301' || code === 'PGRST302') {
    return new AiError(401, 'not_signed_in', 'Your cloud session could not be verified. Sign in again.');
  }
  if (response.status === 403 || code === '42501') {
    return new AiError(403, 'storage_denied', `The database security rules did not allow this account to use ${setup.feature.toLowerCase()}. The app owner needs to check the ${name} policies.`);
  }
  return new AiError(502, 'storage_failed', `${setup.feature} could not be read or updated. Try again.`);
}

async function listRows(identity) {
  return table(identity, SLOTS_TABLE, `?user_id=eq.${identity.userId}&select=slot,provider,model,key_last4,updated_at`);
}

async function listFullRows(identity) {
  return table(identity, SLOTS_TABLE, `?user_id=eq.${identity.userId}&select=*`);
}

async function getRow(identity, slot) {
  const rows = await table(identity, SLOTS_TABLE, `?user_id=eq.${identity.userId}&slot=eq.${slot}&select=*`);
  return rows[0] ?? null;
}

function parseSlot(value) {
  const slot = Number(value);
  if (!Number.isInteger(slot) || slot < 1 || slot > SLOT_COUNT) {
    throw new AiError(400, 'bad_slot', `Slot must be 1 to ${SLOT_COUNT}.`);
  }
  return slot;
}

function parseProvider(value) {
  if (typeof value !== 'string' || !Object.hasOwn(PROVIDERS, value)) {
    throw new AiError(400, 'unsupported_provider', 'That provider is not available yet.');
  }
  return PROVIDERS[value];
}

function checkTextModel(provider, model) {
  if (typeof model !== 'string' || !provider.textModels.includes(model)) {
    throw new AiError(400, 'model_not_allowed', 'That model is not available for this provider.');
  }
}

/** Model for a chat request (Phase 5 rule, kept for its tests): vision model as claimed, text model from the slot. */
export function pickChatModel(requested, row) {
  const provider = PROVIDERS[row.provider];
  if (provider.visionModels.includes(requested)) return requested;
  if (provider.textModels.includes(requested)) return row.model;
  throw new AiError(400, 'model_not_allowed', 'That model is not available for this provider.');
}

async function saveSlot(identity, slot, body, keyBuf) {
  const provider = parseProvider(body.provider);
  checkTextModel(provider, body.model);
  if (typeof body.apiKey === 'string') {
    const apiKey = body.apiKey.trim();
    if (apiKey.length > 200 || !provider.keyPattern.test(apiKey)) {
      throw new AiError(400, 'bad_key', 'That does not look like a valid key for this provider. Check it and try again.');
    }
    const key = keyBuf();
    const sealed = encryptKey(apiKey, { userId: identity.userId, slot }, key);
    const row = {
      user_id: identity.userId,
      slot,
      provider: body.provider,
      model: body.model,
      ...sealed,
      key_last4: apiKey.slice(-4),
      updated_at: new Date().toISOString(),
    };
    const [saved] = (await table(identity, SLOTS_TABLE, '?on_conflict=user_id,slot&select=slot,provider,model,key_last4,updated_at', {
      method: 'POST',
      headers: { prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify(row),
    })) ?? [];
    // Success is claimed only when the database returned the stored row.
    if (!saved) throw new AiError(502, 'storage_failed', 'The key was not saved. Nothing was changed. Try again.');
    return saved;
  }
  const existing = await getRow(identity, slot);
  if (!existing || existing.provider !== body.provider) {
    throw new AiError(409, 'no_key', 'Enter the key for this slot before choosing a model.');
  }
  const [updated] = (await table(identity, SLOTS_TABLE, `?user_id=eq.${identity.userId}&slot=eq.${slot}&select=slot,provider,model,key_last4,updated_at`, {
    method: 'PATCH',
    headers: { prefer: 'return=representation' },
    body: JSON.stringify({ model: body.model, updated_at: new Date().toISOString() }),
  })) ?? [];
  // The row was read above, so an empty result means the change was not stored.
  if (!updated) throw new AiError(502, 'storage_failed', 'The model was not saved. Nothing was changed. Try again.');
  return updated;
}

async function readRaw(req, maxBytes) {
  let total = 0;
  const chunks = [];
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new AiError(413, 'too_large', 'That request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// ---- usage ------------------------------------------------------------------------------------------------

const USAGE_COLUMNS = 'slot,provider,model,outcome,fallback_from,prompt_tokens,completion_tokens,token_source,estimated_cost_usd,created_at';

async function usageToday(identity, now) {
  const since = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate())).toISOString();
  const rows = await table(identity, EVENTS_TABLE,
    `?user_id=eq.${identity.userId}&created_at=gte.${since}&select=${USAGE_COLUMNS}&order=created_at.desc&limit=${USAGE_ROW_LIMIT}`);
  return rows ?? [];
}

async function readLimits(identity) {
  const rows = await table(identity, LIMITS_TABLE, `?user_id=eq.${identity.userId}&select=daily_requests,daily_cost_usd,updated_at`);
  return rows?.[0] ?? null;
}

/** Best-effort write of one usage row. Holds no prompt or key content. A failed write does not change the reply. */
async function recordEvent(identity, event) {
  try {
    await table(identity, EVENTS_TABLE, '', {
      method: 'POST',
      headers: { prefer: 'return=minimal' },
      body: JSON.stringify({ user_id: identity.userId, created_at: new Date().toISOString(), ...event }),
    });
    return true;
  } catch {
    return false;
  }
}

function parseLimitValue(value, { min, max, integer }) {
  if (value === null) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number))) {
    throw new AiError(400, 'bad_limit', 'That limit is not in the allowed range.');
  }
  return number;
}

// ---- routes -----------------------------------------------------------------------------------------------

function headersToObject(headers) {
  return Object.fromEntries([...headers.entries()].map(([name, value]) => [name.toLowerCase(), value]));
}

/** Routing view of stored rows. Keys and ciphertext stay out of it. */
function routeSlots(rows) {
  return rows.map((row) => ({ slot: row.slot, configured: true, provider: row.provider, model: row.model }));
}

function allowedModelIds(providers) {
  return Object.values(providers).flatMap((provider) => [...provider.textModels, ...provider.visionModels]);
}

function errorBody(message, code, extra = {}) {
  return { error: message, code, ...extra };
}

async function chatRoute(ctx) {
  const { identity, deps, corsOrigin, req, res, send } = ctx;
  const body = JSON.parse(await readRaw(req, MAX_CHAT_BODY_BYTES) || '{}');
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AiError(400, 'bad_request', 'The chat request was not valid.');
  }
  if (!allowedModelIds(deps.providers).includes(body.model)) {
    throw new AiError(400, 'model_not_allowed', 'That model is not available for this provider.');
  }
  const now = deps.now();
  const rows = await listFullRows(identity);

  // Usage checks fail closed: if usage cannot be read, nothing is sent.
  let summary;
  try {
    const usage = await usageToday(identity, now);
    summary = summarizeDay(usage, await readLimits(identity), now);
  } catch {
    return send(res, 503, errorBody('Usage limits could not be checked, so the request was not sent. Try again.', 'usage_unavailable'), corsOrigin);
  }
  const gate = checkDailyLimits(summary, deps.inFlight.count(identity.userId), now);
  if (!gate.ok) {
    await recordEvent(identity, { outcome: 'blocked_limit' });
    res.setHeader('retry-after', String(gate.retryAfterSec));
    return send(res, 429, errorBody(gate.message, 'usage_limit'), corsOrigin);
  }

  const cooldownUntil = (providerId) => deps.cooldowns.until(identity.userId, providerId);
  const plan = planRoute({ slots: routeSlots(rows), body, providers: deps.providers, now, cooldownUntil });
  if (!plan.candidates.length) {
    const cooling = plan.rejected.filter((item) => item.kind === 'cooldown');
    if (cooling.length && cooling.length === plan.rejected.length) {
      const until = Math.max(...cooling.map((item) => item.until));
      await recordEvent(identity, { outcome: 'blocked_cooldown', provider: cooling[0].provider });
      res.setHeader('retry-after', String(Math.max(1, Math.ceil((until - now) / 1000))));
      return send(res, 429, errorBody(`The provider is cooling down after a limit. ${describeRejections(plan.rejected)}`, 'cooldown'), corsOrigin);
    }
    return send(res, 409, errorBody(`No configured slot can answer this request. ${describeRejections(plan.rejected)}`, 'no_route'), corsOrigin);
  }

  deps.inFlight.begin(identity.userId);
  let settled = false;
  const settle = () => { if (!settled) { settled = true; deps.inFlight.end(identity.userId); } };
  try {
    const failedProviders = [];
    let lastUpstream = null;
    let lastFailure = null;
    for (const candidate of plan.candidates) {
      if (failedProviders.includes(candidate.provider)) continue;
      const row = rows.find((item) => item.slot === candidate.slot);
      const provider = deps.providers[candidate.provider];
      const fallbackFrom = failedProviders.length ? failedProviders[failedProviders.length - 1] : null;
      const key = decryptKey(row, { userId: identity.userId, slot: candidate.slot }, loadCredentialKey(deps.env));
      const controller = new AbortController();
      res.on('close', () => controller.abort());
      let upstream = null;
      let failure = null;
      try {
        upstream = await deps.fetchImpl(provider.chatUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
          body: JSON.stringify({ ...body, model: candidate.model }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
        });
      } catch (error) {
        failure = classifyFailure({ error });
      }
      if (!failure && !upstream.ok) {
        lastUpstream = { status: upstream.status, text: (await upstream.text()).slice(0, 4000).split(key).join('[redacted]'), headers: headersToObject(upstream.headers) };
        failure = classifyFailure({ status: upstream.status, bodyText: lastUpstream.text, headers: lastUpstream.headers });
      }
      if (failure) {
        lastFailure = failure;
        await recordEvent(identity, {
          slot: candidate.slot, provider: candidate.provider, model: candidate.model, outcome: failure.kind, fallback_from: fallbackFrom,
        });
        if (failure.kind === 'aborted') return undefined;
        if (failure.cooldownSec) deps.cooldowns.set(identity.userId, candidate.provider, failure.cooldownSec, failure.kind);
        failedProviders.push(candidate.provider);
        if (!failure.fallbackEligible) break;
        continue;
      }

      // Success: reply with the provider's bytes unchanged. Usage is recorded when the reply finishes.
      const contentType = upstream.headers.get('content-type') ?? 'application/json';
      const headers = {
        'content-type': contentType,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'access-control-allow-origin': corsOrigin,
        vary: 'Origin',
      };
      const record = async (usage, outcome) => {
        await recordEvent(identity, {
          slot: candidate.slot,
          provider: candidate.provider,
          model: candidate.model,
          outcome,
          fallback_from: fallbackFrom,
          prompt_tokens: usage?.prompt ?? null,
          completion_tokens: usage?.completion ?? null,
          token_source: usage ? 'provider' : 'none',
          estimated_cost_usd: usage ? estimateCostUsd(provider, candidate.model, usage) : null,
        });
        settle();
      };
      if (!contentType.includes('text/event-stream')) {
        const text = await upstream.text();
        let usage = null;
        try { usage = extractUsage(JSON.parse(text)); } catch { usage = null; }
        res.writeHead(upstream.status, headers);
        res.end(text);
        await record(usage, 'ok');
        return undefined;
      }
      const scanner = createUsageScanner();
      const reader = Readable.fromWeb(upstream.body.pipeThrough(scanner.transform));
      let recorded = false;
      const finish = (outcome) => {
        if (recorded) return;
        recorded = true;
        record(scanner.result(), outcome);
      };
      res.writeHead(upstream.status, headers);
      reader.on('end', () => finish('ok'));
      reader.on('error', () => finish('network'));
      res.on('close', () => finish(scanner.result() ? 'ok' : 'aborted'));
      reader.pipe(res);
      return undefined;
    }

    // Nothing succeeded and no compatible fallback was left. Explain it, and pass the provider's own error through.
    const reason = lastFailure ? `The provider returned ${lastFailure.kind.replace('_', ' ')}.` : 'No attempt succeeded.';
    const note = `${reason} No other configured slot on a different provider can answer this request.`;
    if (lastUpstream) {
      const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': corsOrigin, vary: 'Origin' };
      if (lastUpstream.headers['retry-after']) headers['retry-after'] = lastUpstream.headers['retry-after'];
      let message = lastUpstream.text;
      try { message = JSON.parse(lastUpstream.text)?.error?.message ?? lastUpstream.text; } catch { /* plain text */ }
      res.writeHead(lastUpstream.status, headers);
      res.end(JSON.stringify({ error: { message: `${message} ${note}`, type: lastFailure?.kind ?? 'error' }, code: 'no_fallback' }));
      return undefined;
    }
    return send(res, 502, errorBody(`The AI provider could not be reached. ${note}`, 'no_fallback'), corsOrigin);
  } finally {
    settle();
  }
}

/** Handles /api/ai/* requests. Returns after writing a response. */
export async function handleAiRoute(req, res, corsOrigin, deps) {
  const { authenticate, send } = deps;
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  const resolved = {
    fetchImpl: deps.fetchImpl ?? fetch,
    env: deps.env ?? process.env,
    now: deps.now ?? (() => Date.now()),
    providers: deps.providers ?? PROVIDERS,
    cooldowns: deps.cooldowns ?? defaultCooldowns,
    inFlight: deps.inFlight ?? defaultInFlight,
  };
  try {
    const auth = await authenticate(req);
    const identity = {
      userId: auth.userId,
      origin: auth.origin,
      anonKey: req.headers['x-supabase-anon-key'],
      token: req.headers.authorization.match(/^Bearer (.+)$/i)[1],
    };
    const keyBuf = () => loadCredentialKey(resolved.env);

    if (req.method === 'GET' && path === '/api/ai/slots') {
      const rows = await listRows(identity);
      const bySlot = new Map(rows.map((row) => [row.slot, row]));
      const slots = [];
      for (let slot = 1; slot <= SLOT_COUNT; slot += 1) {
        const row = bySlot.get(slot);
        slots.push(row ? { slot, ...maskedSummary(row) } : emptySlot(slot));
      }
      return send(res, 200, { slots }, corsOrigin);
    }

    const slotMatch = path.match(/^\/api\/ai\/slots\/([0-9]+)$/);
    if (slotMatch && req.method === 'PUT') {
      const slot = parseSlot(slotMatch[1]);
      const body = JSON.parse(await readRaw(req, 16 * 1024) || '{}');
      const saved = await saveSlot(identity, slot, body, keyBuf);
      return send(res, 200, { slot, ...maskedSummary(saved) }, corsOrigin);
    }
    if (slotMatch && req.method === 'DELETE') {
      const slot = parseSlot(slotMatch[1]);
      await table(identity, SLOTS_TABLE, `?user_id=eq.${identity.userId}&slot=eq.${slot}`, { method: 'DELETE' });
      return send(res, 200, emptySlot(slot), corsOrigin);
    }

    if (req.method === 'GET' && path === '/api/ai/usage') {
      const now = resolved.now();
      const rows = await listFullRows(identity);
      const usage = await usageToday(identity, now);
      const limits = await readLimits(identity);
      const summary = summarizeDay(usage, limits, now);
      const preview = planRoute({ slots: routeSlots(rows), body: { messages: [] }, providers: resolved.providers, now, cooldownUntil: (p) => resolved.cooldowns.until(identity.userId, p) });
      const cooldowns = resolved.cooldowns.list(identity.userId, Object.keys(resolved.providers)).map((item) => ({
        provider: item.provider,
        untilIso: new Date(item.until).toISOString(),
        reason: item.kind,
      }));
      const recent = usage.slice(0, 5).map((row) => ({
        at: row.created_at,
        slot: row.slot,
        provider: row.provider,
        model: row.model,
        outcome: row.outcome,
        fallbackFrom: row.fallback_from ?? null,
        tokenSource: row.token_source ?? 'none',
      }));
      return send(res, 200, {
        ...summary,
        routing: {
          primary: preview.candidates[0] ?? null,
          candidates: preview.candidates,
          rejected: preview.rejected.map(({ slot, provider, reason }) => ({ slot, provider, reason })),
          note: preview.candidates.length ? null : describeRejections(preview.rejected),
        },
        cooldowns,
        recent,
        inFlight: resolved.inFlight.count(identity.userId),
      }, corsOrigin);
    }
    if (req.method === 'PUT' && path === '/api/ai/usage/limits') {
      const body = JSON.parse(await readRaw(req, 4 * 1024) || '{}');
      const values = {
        user_id: identity.userId,
        daily_requests: parseLimitValue(body.dailyRequests ?? null, { min: 1, max: 100000, integer: true }),
        daily_cost_usd: parseLimitValue(body.dailyCostUsd ?? null, { min: 0.01, max: 100000, integer: false }),
        updated_at: new Date().toISOString(),
      };
      const [saved] = await table(identity, LIMITS_TABLE, '?on_conflict=user_id&select=daily_requests,daily_cost_usd,updated_at', {
        method: 'POST',
        headers: { prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify(values),
      });
      return send(res, 200, saved ?? values, corsOrigin);
    }

    if (req.method === 'POST' && path === '/api/ai/groq/chat') {
      return await chatRoute({ identity, deps: resolved, corsOrigin, req, res, send, url });
    }

    return send(res, 404, { error: 'Not found.' }, corsOrigin);
  } catch (error) {
    if (error instanceof AiError) return send(res, error.status, { error: error.message, code: error.code }, corsOrigin);
    if (error?.status) return send(res, error.status, { error: error.message }, corsOrigin);
    if (error instanceof SyntaxError) return send(res, 400, { error: 'The request was not valid JSON.', code: 'bad_json' }, corsOrigin);
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      return send(res, 504, { error: 'The AI provider took too long to respond.', code: 'timeout' }, corsOrigin);
    }
    return send(res, 502, { error: 'The AI service could not complete the request.', code: 'failed' }, corsOrigin);
  }
}

// Process-wide state. Cooldowns and in-flight counts reset when the service restarts (see Repair Register).
let defaultCooldowns = createCooldownStore();
let defaultInFlight = createInFlightCounter();

/** Test-only: clears cooldowns and in-flight counts between test cases. */
export function resetAiRuntimeStateForTests() {
  defaultCooldowns = createCooldownStore();
  defaultInFlight = createInFlightCounter();
}

// Exported so tests can check the chat model rules directly.
export { requiredCapabilities, modelForRoute };
