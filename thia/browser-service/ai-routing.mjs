// Pure routing rules for AI key slots (Phase 6). No network, no storage, so every rule can be tested directly.
//
// Rules:
// - Slots are tried in slot-number order. A slot is a candidate only if its provider is implemented, its model
//   supports what the request needs (text, vision, browser search), and its provider is not cooling down for the user.
// - Fallback is allowed only to a slot on a DIFFERENT provider, and only after a failure that happened before any
//   reply was sent (invalid model, outage, timeout, network). Another key on the same provider is never a
//   fallback, so a quota is never worked around with a second key.
// - Rate limits never fall back. They open a cooldown for that user and provider.

// Provider registry. Only providers with an implemented, tested adapter appear here.
// Groq: models and capabilities from console.groq.com model pages and the Groq API reference (checked 2026-12-24).
// Prices are list prices in USD per 1M tokens, from the same model pages.
export const PROVIDERS = Object.freeze({
  groq: Object.freeze({
    id: 'groq',
    label: 'Groq',
    chatUrl: 'https://api.groq.com/openai/v1/chat/completions',
    textModels: Object.freeze(['openai/gpt-oss-120b']),
    visionModels: Object.freeze(['qwen/qwen3.8-27b']),
    browserSearchModels: Object.freeze(['openai/gpt-oss-120b']),
    pricing: Object.freeze({
      'openai/gpt-oss-120b': Object.freeze({ inputPerMTok: 0.33, outputPerMTok: 0.71 }),
      'qwen/qwen3.8-27b': Object.freeze({ inputPerMTok: 0.8, outputPerMTok: 4.0 }),
    }),
    keyPattern: /^gsk_[A-Za-z0-9_-]{20,200}$/,
  }),
});

export const DEFAULT_RATE_LIMIT_WAIT_SEC = 60;
export const MAX_COOLDOWN_SEC = 3600;
const OUTAGE_COOLDOWN_SEC = 30;
const NETWORK_COOLDOWN_SEC = 15;

/** What a request needs, read from its content (never from the caller's claim). */
export function requiredCapabilities(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const hasImages = messages.some((m) => Array.isArray(m?.content) && m.content.some((part) => part?.type === 'image_url'));
  // A claimed vision model selects the vision route. The claim only picks an allowed model, so it cannot escalate.
  const claimsVision = Object.values(PROVIDERS).some((provider) => provider.visionModels.includes(body?.model));
  const vision = hasImages || claimsVision;
  const tools = Array.isArray(body?.tools) ? body.tools : [];
  return {
    vision,
    tools: tools.length > 0,
    browserSearch: tools.some((tool) => tool?.type === 'browser_search'),
  };
}

/** The model a provider would use for this request, or a reason it cannot serve it. */
export function modelForRoute(provider, requirements, slotModel) {
  if (requirements.vision) {
    if (!provider.visionModels.length) return { reason: `${provider.label} has no vision model` };
    if (requirements.browserSearch) return { reason: 'browser search cannot be used with images' };
    return { model: provider.visionModels[0] };
  }
  if (!provider.textModels.includes(slotModel)) return { reason: `slot model ${slotModel} is not available` };
  if (requirements.browserSearch && !provider.browserSearchModels.includes(slotModel)) {
    return { reason: `${slotModel} does not support browser search` };
  }
  return { model: slotModel };
}

/**
 * Chooses candidate slots for a request.
 * slots: [{ slot, configured, provider, model }]
 * cooldownUntil(providerId): epoch ms until which that provider is cooling down for this user (0 if not).
 * exclude: provider ids that already failed for this request.
 */
export function planRoute({ slots, body, providers = PROVIDERS, now = Date.now(), cooldownUntil = () => 0, exclude = [] }) {
  const requirements = requiredCapabilities(body);
  const candidates = [];
  const rejected = [];
  const configured = (slots ?? []).filter((slot) => slot.configured).sort((a, b) => a.slot - b.slot);
  for (const slot of configured) {
    const provider = providers[slot.provider];
    if (!provider) {
      rejected.push({ slot: slot.slot, provider: slot.provider, reason: 'provider not available yet', kind: 'unsupported' });
      continue;
    }
    if (exclude.includes(provider.id)) {
      rejected.push({ slot: slot.slot, provider: provider.id, reason: 'an earlier attempt on this provider failed', kind: 'excluded' });
      continue;
    }
    const until = cooldownUntil(provider.id) ?? 0;
    if (until > now) {
      rejected.push({ slot: slot.slot, provider: provider.id, reason: `cooling down until ${new Date(until).toISOString()}`, kind: 'cooldown', until });
      continue;
    }
    const choice = modelForRoute(provider, requirements, slot.model);
    if (choice.reason) {
      rejected.push({ slot: slot.slot, provider: provider.id, reason: choice.reason, kind: 'incompatible' });
      continue;
    }
    candidates.push({
      slot: slot.slot,
      provider: provider.id,
      model: choice.model,
      reason: candidates.length === 0 ? 'primary: lowest-numbered compatible slot' : 'fallback: different provider',
    });
  }
  return { requirements, candidates, rejected };
}

function durationSec(text) {
  const raw = String(text).trim();
  const millis = /^(\d+(?:\.\d+)?)ms$/.exec(raw);
  if (millis) return Number(millis[1]) / 1000;
  const parts = /^(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(raw);
  if (!parts || !raw) return null;
  return Number(parts[1] ?? 0) * 60 + Number(parts[2] ?? 0);
}

/** Seconds the provider asked us to wait: retry-after, else reset headers, else the body text. Null if none. */
export function retryAfterSec(headers = {}, bodyText = '') {
  const plain = Number(headers['retry-after']);
  if (headers['retry-after'] !== undefined && Number.isFinite(plain) && plain >= 0) return Math.min(plain, MAX_COOLDOWN_SEC);
  const resets = ['x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens']
    .map((name) => durationSec(headers[name] ?? '')).filter((value) => value !== null);
  if (resets.length) return Math.min(Math.max(...resets), MAX_COOLDOWN_SEC);
  const inText = /try again in\s+(\d+(?:\.\d+)?m\d+(?:\.\d+)?s|\d+(?:\.\d+)?ms|\d+(?:\.\d+)?s|\d+(?:\.\d+)?m)/i.exec(String(bodyText));
  if (inText) {
    const sec = durationSec(inText[1]);
    if (sec !== null) return Math.min(sec, MAX_COOLDOWN_SEC);
  }
  return null;
}

/** Classifies one upstream failure. `status` is the HTTP status, or null for a transport error. */
export function classifyFailure({ status = null, bodyText = '', headers = {}, error = null }) {
  if (error) {
    if (error.name === 'TimeoutError') return { kind: 'timeout', fallbackEligible: true, cooldownSec: OUTAGE_COOLDOWN_SEC, retryAfterSec: null };
    if (error.name === 'AbortError') return { kind: 'aborted', fallbackEligible: false, cooldownSec: 0, retryAfterSec: null };
    return { kind: 'network', fallbackEligible: true, cooldownSec: NETWORK_COOLDOWN_SEC, retryAfterSec: null };
  }
  const text = String(bodyText).toLowerCase();
  if (status === 401 || status === 403) return { kind: 'auth', fallbackEligible: false, cooldownSec: 0, retryAfterSec: null };
  if (status === 429) {
    const wait = retryAfterSec(headers, bodyText);
    return { kind: 'rate_limit', fallbackEligible: false, cooldownSec: wait ?? DEFAULT_RATE_LIMIT_WAIT_SEC, retryAfterSec: wait };
  }
  if (status === 408) return { kind: 'timeout', fallbackEligible: true, cooldownSec: OUTAGE_COOLDOWN_SEC, retryAfterSec: null };
  if (status >= 500) return { kind: 'outage', fallbackEligible: true, cooldownSec: OUTAGE_COOLDOWN_SEC, retryAfterSec: null };
  if ((status === 400 || status === 404 || status === 422) && /model/.test(text)
    && /(not found|does not exist|not supported|decommission|no longer|unavailable|invalid model)/.test(text)) {
    return { kind: 'invalid_model', fallbackEligible: true, cooldownSec: 0, retryAfterSec: null };
  }
  if (status === 400 || status === 422) return { kind: 'request', fallbackEligible: false, cooldownSec: 0, retryAfterSec: null };
  return { kind: 'other', fallbackEligible: false, cooldownSec: 0, retryAfterSec: null };
}

/** Plain-language summary of why slots were skipped, for error messages and Settings. */
export function describeRejections(rejected) {
  if (!rejected.length) return 'No slot is configured. Add a key in Settings.';
  return rejected.map((item) => `Slot ${item.slot} (${item.provider}): ${item.reason}`).join('. ') + '.';
}
