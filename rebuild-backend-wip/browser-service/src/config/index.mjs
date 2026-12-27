// Startup configuration loading and validation.
// Validation never throws for missing deployment settings: the service still starts,
// answers /health, and returns a stable SERVICE_MISCONFIGURED 503 on API routes.
// Secrets are read here but never echoed back in errors, logs or responses.

/** Normalizes a Supabase project URL to its origin, or returns null if invalid. */
export function normalizeProjectOrigin(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 300) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '/') return null;
  return url.origin;
}

/** Parses BROWSER_WORKSPACE_ORIGINS (comma separated, bare origins only). Returns { origins, problems }. */
export function parseOriginList(value) {
  const origins = [];
  const problems = [];
  if (typeof value !== 'string' || !value.trim()) return { origins, problems };
  for (const raw of value.split(',')) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let url;
    try {
      url = new URL(trimmed);
    } catch {
      problems.push('BROWSER_WORKSPACE_ORIGINS contains an invalid origin');
      continue;
    }
    if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
      problems.push('BROWSER_WORKSPACE_ORIGINS entries must be bare origins');
      continue;
    }
    origins.push(url.origin);
  }
  return { origins: [...new Set(origins)], problems };
}

// The contract fixes transfers at 25 MB. Configuration may lower these limits but never raise them above that.
const MAX_TRANSFER_BYTES = 25 * 1024 * 1024;
const MAX_UPLOAD_BODY_BYTES = Math.ceil((MAX_TRANSFER_BYTES * 4) / 3) + 32_000;

/** Parses a positive integer within [1, max]. Out-of-range or non-integer values are a named startup problem. */
function parsePositiveInt(value, fallback, name, problems, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0 || n > max) {
    problems.push(`${name} must be a positive integer no greater than ${max}`);
    return fallback;
  }
  return n;
}

/**
 * Builds a frozen, typed configuration from the environment.
 * `problems` lists startup misconfigurations by name only (never values).
 */
export function loadConfig(env = process.env) {
  const problems = [];
  const projectOrigin = normalizeProjectOrigin(env.BROWSER_SUPABASE_URL);
  if (!projectOrigin) {
    problems.push('BROWSER_SUPABASE_URL must be set to an https project URL');
  }
  const { origins, problems: originProblems } = parseOriginList(env.BROWSER_WORKSPACE_ORIGINS);
  problems.push(...originProblems);
  const hyperbrowserApiKey = typeof env.HYPERBROWSER_API_KEY === 'string' && env.HYPERBROWSER_API_KEY.trim()
    ? env.HYPERBROWSER_API_KEY.trim()
    : null;
  if (!hyperbrowserApiKey) problems.push('HYPERBROWSER_API_KEY must be set');

  const config = {
    port: parsePositiveInt(env.PORT, 8787, 'PORT', problems, 65535),
    supabase: Object.freeze({ projectOrigin }),
    allowedOrigins: Object.freeze(origins),
    limits: Object.freeze({
      maxUploadBytes: parsePositiveInt(env.BROWSER_MAX_UPLOAD_BYTES, MAX_TRANSFER_BYTES, 'BROWSER_MAX_UPLOAD_BYTES', problems, MAX_TRANSFER_BYTES),
      maxDownloadBytes: parsePositiveInt(env.BROWSER_MAX_DOWNLOAD_BYTES, MAX_TRANSFER_BYTES, 'BROWSER_MAX_DOWNLOAD_BYTES', problems, MAX_TRANSFER_BYTES),
      maxUploadBodyBytes: parsePositiveInt(env.BROWSER_MAX_UPLOAD_BODY_BYTES, MAX_UPLOAD_BODY_BYTES, 'BROWSER_MAX_UPLOAD_BODY_BYTES', problems, MAX_UPLOAD_BODY_BYTES),
      maxActionBodyBytes: 16_000,
    }),
    timeouts: Object.freeze({
      providerMs: parsePositiveInt(env.BROWSER_PROVIDER_TIMEOUT_MS, 20000, 'BROWSER_PROVIDER_TIMEOUT_MS', problems, 120_000),
      authMs: parsePositiveInt(env.BROWSER_AUTH_TIMEOUT_MS, 8000, 'BROWSER_AUTH_TIMEOUT_MS', problems, 30_000),
    }),
    // Per-user rate limits. Process-local (single instance); see src/limits/rate-limiter.mjs.
    rates: Object.freeze({
      startCooldownMs: parsePositiveInt(env.BROWSER_RATE_START_COOLDOWN_MS, 5000, 'BROWSER_RATE_START_COOLDOWN_MS', problems, 3_600_000),
      startsPerHour: parsePositiveInt(env.BROWSER_RATE_STARTS_PER_HOUR, 20, 'BROWSER_RATE_STARTS_PER_HOUR', problems, 1000),
      actionsPerMinute: parsePositiveInt(env.BROWSER_RATE_ACTIONS_PER_MINUTE, 120, 'BROWSER_RATE_ACTIONS_PER_MINUTE', problems, 10_000),
    }),
    // Secret: held in memory only. Never log or return this value.
    hyperbrowserApiKey,
    problems: Object.freeze([...problems]),
  };
  return Object.freeze(config);
}

/** Summary safe to log: never includes keys or tokens. */
export function describeConfig(config) {
  return {
    port: config.port,
    projectOrigin: config.supabase.projectOrigin,
    allowedOriginCount: config.allowedOrigins.length,
    providerConfigured: Boolean(config.hyperbrowserApiKey),
    problems: [...config.problems],
    limits: { ...config.limits },
    timeouts: { ...config.timeouts },
    rates: { ...config.rates },
  };
}
