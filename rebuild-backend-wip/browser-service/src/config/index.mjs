// Startup configuration loading and validation.
// Secrets are read here but never echoed back in errors or logs.

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
    this.code = 'SERVICE_MISCONFIGURED';
  }
}

// Normalizes a Supabase project URL to its origin, or returns null if invalid.
export function normalizeProjectOrigin(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  return url.origin;
}

// Parses BROWSER_WORKSPACE_ORIGINS (comma separated exact origins).
export function parseOriginList(value) {
  if (typeof value !== 'string' || !value.trim()) return [];
  const origins = [];
  for (const raw of value.split(',')) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let url;
    try {
      url = new URL(trimmed);
    } catch {
      throw new ConfigError('BROWSER_WORKSPACE_ORIGINS contains an invalid origin');
    }
    if (url.pathname !== '/' || url.search || url.hash) {
      throw new ConfigError('BROWSER_WORKSPACE_ORIGINS entries must be bare origins');
    }
    origins.push(url.origin);
  }
  return [...new Set(origins)];
}

function parsePositiveInt(value, fallback, name) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new ConfigError(`${name} must be a positive integer`);
  }
  return n;
}

// Validates the environment and returns a frozen, typed configuration.
// Required values fail fast at startup. Optional values use defaults.
export function loadConfig(env = process.env) {
  const projectOrigin = normalizeProjectOrigin(env.BROWSER_SUPABASE_URL);
  if (!projectOrigin) {
    // Missing or malformed pin: the service must not serve authenticated routes.
    throw new ConfigError('BROWSER_SUPABASE_URL must be an https project URL');
  }

  const config = {
    port: parsePositiveInt(env.PORT, 8787, 'PORT'),
    supabase: Object.freeze({ projectOrigin }),
    allowedOrigins: Object.freeze(parseOriginList(env.BROWSER_WORKSPACE_ORIGINS)),
    limits: Object.freeze({
      maxUploadBytes: parsePositiveInt(env.BROWSER_MAX_UPLOAD_BYTES, 25 * 1024 * 1024, 'BROWSER_MAX_UPLOAD_BYTES'),
      maxDownloadBytes: parsePositiveInt(env.BROWSER_MAX_DOWNLOAD_BYTES, 25 * 1024 * 1024, 'BROWSER_MAX_DOWNLOAD_BYTES'),
      maxBodyBytes: parsePositiveInt(env.BROWSER_MAX_BODY_BYTES, 40 * 1024 * 1024, 'BROWSER_MAX_BODY_BYTES'),
    }),
    timeouts: Object.freeze({
      providerMs: parsePositiveInt(env.BROWSER_PROVIDER_TIMEOUT_MS, 20000, 'BROWSER_PROVIDER_TIMEOUT_MS'),
      authMs: parsePositiveInt(env.BROWSER_AUTH_TIMEOUT_MS, 8000, 'BROWSER_AUTH_TIMEOUT_MS'),
    }),
    // Secret: held in memory only. Never log or return this value.
    hyperbrowserApiKey: typeof env.HYPERBROWSER_API_KEY === 'string' && env.HYPERBROWSER_API_KEY.trim()
      ? env.HYPERBROWSER_API_KEY.trim()
      : null,
  };
  return Object.freeze(config);
}

// Summary safe to log: never includes keys or tokens.
export function describeConfig(config) {
  return {
    port: config.port,
    projectOrigin: config.supabase.projectOrigin,
    allowedOriginCount: config.allowedOrigins.length,
    providerConfigured: Boolean(config.hyperbrowserApiKey),
    limits: { ...config.limits },
    timeouts: { ...config.timeouts },
  };
}
