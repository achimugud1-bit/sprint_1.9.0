// Usage tracking, daily limits and cooldown state for AI key slots (Phase 6). Pure functions and small in-memory
// stores. Records hold no prompt text and no keys: only provider, model, outcome, and token counts that the
// provider reported.
// Counts are per process. A restart clears in-memory cooldowns and in-flight counts (see the Repair Register).

export const DAILY_WARNING_SHARE = 0.8;

export function utcDayStart(now) {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function nextUtcMidnight(now) {
  return utcDayStart(now) + 24 * 60 * 60 * 1000;
}

function count(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/** Provider-reported usage from a chat completion object, or null. Groq puts stream totals in x_groq.usage. */
export function extractUsage(payload) {
  const usage = payload?.usage ?? payload?.x_groq?.usage;
  if (!usage || typeof usage !== 'object') return null;
  const prompt = count(usage.prompt_tokens);
  const completion = count(usage.completion_tokens);
  return prompt === null || completion === null ? null : { prompt, completion };
}

/**
 * Passes an SSE stream through unchanged while reading the usage object the provider sends, if any.
 * `result()` is null when the provider reported no counts. Nothing is estimated.
 */
export function createUsageScanner() {
  const decoder = new TextDecoder();
  let pending = '';
  let found = null;
  const readLine = (line) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    try {
      const usage = extractUsage(JSON.parse(data));
      if (usage) found = usage;
    } catch {
      // Not JSON: ignore the line. The bytes were already forwarded unchanged.
    }
  };
  const transform = new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) readLine(line);
    },
    flush() {
      pending += decoder.decode();
      if (pending) readLine(pending);
      pending = '';
    },
  });
  return { transform, result: () => found };
}

/** Estimated cost from provider-reported tokens at list price. Null when either is unknown. */
export function estimateCostUsd(provider, model, usage) {
  const price = provider?.pricing?.[model];
  if (!price || !usage) return null;
  const cost = (usage.prompt * price.inputPerMTok + usage.completion * price.outputPerMTok) / 1_000_000;
  return Math.round(cost * 1e6) / 1e6;
}

const isBlocked = (row) => String(row.outcome ?? '').startsWith('blocked_');

/**
 * Summarises today's usage rows (UTC day). Only rows for upstream calls count toward requests and limits.
 * Token totals include only provider-reported counts (token_source 'provider').
 */
export function summarizeDay(rows, limits, now) {
  const dayStart = utcDayStart(now);
  const today = rows.filter((row) => Date.parse(row.created_at) >= dayStart);
  const upstream = today.filter((row) => !isBlocked(row));
  const ok = upstream.filter((row) => row.outcome === 'ok');
  const reported = ok.filter((row) => row.token_source === 'provider' && count(row.prompt_tokens) !== null);
  const priced = ok.filter((row) => row.estimated_cost_usd !== null && row.estimated_cost_usd !== undefined);
  const summary = {
    day: new Date(dayStart).toISOString().slice(0, 10),
    resetAt: new Date(nextUtcMidnight(now)).toISOString(),
    requests: upstream.length,
    okRequests: ok.length,
    failures: upstream.filter((row) => row.outcome !== 'ok' && row.outcome !== 'aborted').length,
    fallbacks: upstream.filter((row) => row.fallback_from).length,
    blocked: today.filter(isBlocked).length,
    tokens: {
      promptReported: reported.reduce((sum, row) => sum + row.prompt_tokens, 0),
      completionReported: reported.reduce((sum, row) => sum + row.completion_tokens, 0),
      reportedReplies: reported.length,
      unreportedReplies: ok.length - reported.length,
    },
    estimatedCostUsd: priced.length ? Math.round(priced.reduce((sum, row) => sum + row.estimated_cost_usd, 0) * 1e6) / 1e6 : null,
    pricedReplies: priced.length,
    limits: {
      dailyRequests: limits?.daily_requests ?? null,
      dailyCostUsd: limits?.daily_cost_usd ?? null,
    },
  };
  summary.warnings = limitWarnings(summary);
  return summary;
}

function limitWarnings(summary) {
  const warnings = [];
  const { dailyRequests, dailyCostUsd } = summary.limits;
  if (dailyRequests && summary.requests >= dailyRequests) {
    warnings.push(`Daily request limit reached (${summary.requests} of ${dailyRequests}). New requests are paused until ${summary.resetAt} (UTC midnight).`);
  } else if (dailyRequests && summary.requests >= dailyRequests * DAILY_WARNING_SHARE) {
    warnings.push(`${summary.requests} of ${dailyRequests} daily requests used.`);
  }
  if (dailyCostUsd && summary.estimatedCostUsd !== null) {
    if (summary.estimatedCostUsd >= dailyCostUsd) {
      warnings.push(`Estimated daily cost limit reached ($${summary.estimatedCostUsd.toFixed(4)} of $${dailyCostUsd}). New requests are paused until ${summary.resetAt} (UTC midnight).`);
    } else if (summary.estimatedCostUsd >= dailyCostUsd * DAILY_WARNING_SHARE) {
      warnings.push(`Estimated cost $${summary.estimatedCostUsd.toFixed(4)} of your $${dailyCostUsd} daily limit.`);
    }
  }
  return warnings;
}

/**
 * Decides whether a new request may start. Checks run before anything is sent, so a request already streaming
 * is never cut off. `inFlight` counts requests that have started today but not yet finished.
 */
export function checkDailyLimits(summary, inFlight = 0, now = Date.now()) {
  const { dailyRequests, dailyCostUsd } = summary.limits;
  if (dailyRequests && summary.requests + inFlight >= dailyRequests) {
    return {
      ok: false,
      message: `Daily request limit reached (${dailyRequests}). Requests resume at ${summary.resetAt} (UTC midnight), or raise the limit in Settings.`,
      retryAfterSec: Math.ceil((nextUtcMidnight(now) - now) / 1000),
    };
  }
  if (dailyCostUsd && summary.estimatedCostUsd !== null && summary.estimatedCostUsd >= dailyCostUsd) {
    return {
      ok: false,
      message: `Estimated daily cost limit reached ($${dailyCostUsd}). Requests resume at ${summary.resetAt} (UTC midnight), or raise the limit in Settings. The estimate uses list prices and provider-reported tokens.`,
      retryAfterSec: Math.ceil((nextUtcMidnight(now) - now) / 1000),
    };
  }
  return { ok: true };
}

/** Per-user, per-provider cooldowns after rate limits and outages. Keys are never part of the state. */
export function createCooldownStore(clock = () => Date.now()) {
  const entries = new Map();
  const key = (userId, provider) => `${userId}\u0000${provider}`;
  return {
    until(userId, provider) {
      const entry = entries.get(key(userId, provider));
      if (!entry) return 0;
      if (entry.until <= clock()) {
        entries.delete(key(userId, provider));
        return 0;
      }
      return entry.until;
    },
    set(userId, provider, seconds, kind) {
      if (!seconds || seconds <= 0) return 0;
      const until = clock() + seconds * 1000;
      const current = entries.get(key(userId, provider));
      if (!current || current.until < until) entries.set(key(userId, provider), { until, kind });
      return entries.get(key(userId, provider)).until;
    },
    list(userId, providers) {
      return providers
        .map((provider) => ({ provider, until: this.until(userId, provider), kind: entries.get(key(userId, provider))?.kind ?? null }))
        .filter((item) => item.until > 0);
    },
  };
}

/** Requests that have started for each user and have not finished. Used with the daily request limit. */
export function createInFlightCounter() {
  const counts = new Map();
  return {
    count: (userId) => counts.get(userId) ?? 0,
    begin(userId) { counts.set(userId, (counts.get(userId) ?? 0) + 1); },
    end(userId) {
      const next = (counts.get(userId) ?? 1) - 1;
      if (next > 0) counts.set(userId, next);
      else counts.delete(userId);
    },
  };
}
