// Per-user AI provider slots. Keys are encrypted here (AES-256-GCM, server-held key) and stored in
// the ai_provider_slots table. Every database call uses the caller's own access token, so row-level
// security enforces ownership, and the query also filters by the verified user id. Keys are never
// returned to the browser: list responses carry a masked suffix only, and the chat proxy adds the key
// on the server. Only providers with an implemented, tested adapter are listed (Groq today).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';

export const SLOT_COUNT = 4;
const MAX_KEY_CHARS = 200;
const MAX_CHAT_BODY_BYTES = 4 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 120_000;

export const PROVIDERS = Object.freeze({
  groq: Object.freeze({
    label: 'Groq',
    chatUrl: 'https://api.groq.com/openai/v1/chat/completions',
    textModels: Object.freeze(['openai/gpt-oss-120b']),
    visionModels: Object.freeze(['qwen/qwen3.8-27b']),
    keyPattern: /^gsk_[A-Za-z0-9_-]{20,200}$/,
  }),
});

export class AiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function loadCredentialKey(env = process.env) {
  const raw = (env.AI_CREDENTIAL_KEY ?? '').trim();
  const key = raw ? Buffer.from(raw, 'base64') : Buffer.alloc(0);
  if (key.length !== 32) {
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

async function storage(identity, query, init = {}) {
  const response = await fetch(`${identity.origin}/rest/v1/ai_provider_slots${query}`, {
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
  if (!response.ok) {
    throw new AiError(502, 'storage_failed', 'Saved AI keys could not be read or updated. Try again.');
  }
  return response.status === 204 ? null : response.json();
}

async function listRows(identity) {
  return storage(identity, `?user_id=eq.${identity.userId}&select=slot,provider,model,key_last4,updated_at`);
}

async function getRow(identity, slot) {
  const rows = await storage(identity, `?user_id=eq.${identity.userId}&slot=eq.${slot}&select=*`);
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
  const provider = PROVIDERS[value];
  if (typeof value !== 'string' || !Object.hasOwn(PROVIDERS, value) || !provider) {
    throw new AiError(400, 'unsupported_provider', 'That provider is not available yet.');
  }
  return provider;
}

function checkTextModel(provider, model) {
  if (typeof model !== 'string' || !provider.textModels.includes(model)) {
    throw new AiError(400, 'model_not_allowed', 'That model is not available for this provider.');
  }
}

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
    if (apiKey.length > MAX_KEY_CHARS || !provider.keyPattern.test(apiKey)) {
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
    const [saved] = await storage(identity, '?on_conflict=user_id,slot&select=slot,provider,model,key_last4,updated_at', {
      method: 'POST',
      headers: { prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify(row),
    });
    return saved ?? row;
  }
  const existing = await getRow(identity, slot);
  if (!existing || existing.provider !== body.provider) {
    throw new AiError(409, 'no_key', 'Enter the key for this slot before choosing a model.');
  }
  const [updated] = await storage(identity, `?user_id=eq.${identity.userId}&slot=eq.${slot}&select=slot,provider,model,key_last4,updated_at`, {
    method: 'PATCH',
    headers: { prefer: 'return=representation' },
    body: JSON.stringify({ model: body.model, updated_at: new Date().toISOString() }),
  });
  return updated ?? { ...existing, model: body.model };
}

async function readRaw(req, maxBytes) {
  let total = 0;
  const chunks = [];
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new AiError(413, too_large, "That request is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Handles /api/ai/* requests. Returns after writing a response. */
export async function handleAiRoute(req, res, corsOrigin, deps) {
  const { authenticate, send, fetchImpl = fetch, env = process.env } = deps;
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  try {
    const auth = await authenticate(req);
    const identity = {
      userId: auth.userId,
      origin: auth.origin,
      anonKey: req.headers['x-supabase-anon-key'],
      token: req.headers.authorization.match(/^Bearer (.+)$/i)[1],
    };
    const keyBuf = () => loadCredentialKey(env);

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
      await storage(identity, `?user_id=eq.${identity.userId}&slot=eq.${slot}`, { method: 'DELETE' });
      return send(res, 200, emptySlot(slot), corsOrigin);
    }

    if (req.method === 'POST' && path === '/api/ai/groq/chat') {
      const slot = parseSlot(url.searchParams.get('slot') ?? '');
      const row = await getRow(identity, slot);
      if (!row) throw new AiError(409, 'no_key', 'No key is saved for this slot. Add one in Settings → AI keys.');
      if (row.provider !== 'groq') throw new AiError(400, 'unsupported_provider', 'That provider is not available yet.');
      const body = JSON.parse(await readRaw(req, MAX_CHAT_BODY_BYTES) || '{}');
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new AiError(400, 'bad_request', 'The chat request was not valid.');
      }
      const key = decryptKey(row, { userId: identity.userId, slot }, keyBuf());
      const provider = PROVIDERS.groq;
      const upstreamBody = { ...body, model: pickChatModel(body.model, row) };
      const controller = new AbortController();
      res.on('close', () => controller.abort());
      const upstream = await fetchImpl(provider.chatUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify(upstreamBody),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
      });
      const contentType = upstream.headers.get('content-type') ?? 'application/json';
      const headers = {
        'content-type': contentType,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'access-control-allow-origin': corsOrigin,
        vary: 'Origin',
      };
      if (!upstream.ok) {
        const text = (await upstream.text()).slice(0, 4000).split(key).join('[redacted]');
        res.writeHead(upstream.status, headers);
        return res.end(text);
      }
      res.writeHead(upstream.status, headers);
      if (!upstream.body) return res.end();
      Readable.fromWeb(upstream.body).pipe(res);
      return undefined;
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
