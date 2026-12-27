// Process-local, per-user fixed-window rate limiter. Single instance only: counters are not shared
// across instances, so this does not provide distributed limiting.
//
// Memory is bounded: expired windows are swept, and when `maxKeys` distinct keys are tracked the
// limiter FAILS CLOSED for new keys (rejecting them for one window) instead of evicting active ones.
export const DEFAULT_MAX_KEYS = 10_000;

export function createRateLimiter({ rules, maxKeys = DEFAULT_MAX_KEYS, clock = Date.now } = {}) {
  const counters = new Map(); // `${rule}:${key}` -> { start, count }
  for (const [name, rule] of Object.entries(rules ?? {})) {
    if (!Number.isInteger(rule.limit) || rule.limit <= 0 || !Number.isInteger(rule.windowMs) || rule.windowMs <= 0) {
      throw new Error(`Invalid rate rule: ${name}`);
    }
  }

  function sweep(now) {
    for (const [key, entry] of counters) {
      const rule = rules[key.slice(0, key.indexOf(':'))];
      if (!rule || now - entry.start >= rule.windowMs) counters.delete(key);
    }
  }

  return {
    /**
     * Consumes one unit for `key` under `ruleName`.
     * Returns { allowed: true } or { allowed: false, retryAfterSeconds } (always >= 1).
     */
    consume(ruleName, key) {
      const rule = rules?.[ruleName];
      if (!rule) throw new Error(`Unknown rate rule: ${ruleName}`);
      const now = clock();
      const id = `${ruleName}:${key}`;
      let entry = counters.get(id);
      if (entry && now - entry.start >= rule.windowMs) {
        counters.delete(id);
        entry = undefined;
      }
      if (!entry) {
        if (counters.size >= maxKeys) {
          sweep(now);
        }
        if (counters.size >= maxKeys) {
          return { allowed: false, retryAfterSeconds: Math.ceil(rule.windowMs / 1000) };
        }
        entry = { start: now, count: 0 };
        counters.set(id, entry);
      }
      if (entry.count >= rule.limit) {
        const retryAfterMs = rule.windowMs - (now - entry.start);
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
      }
      entry.count += 1;
      return { allowed: true };
    },

    /** Number of tracked keys (for tests and diagnostics). */
    get size() {
      return counters.size;
    },

    /** Removes expired windows now. Returns how many were removed. */
    sweep() {
      const before = counters.size;
      sweep(clock());
      return before - counters.size;
    },
  };
}
