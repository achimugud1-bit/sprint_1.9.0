/** Pins the one Supabase project this service accepts identities from. Public configuration, not a secret. */
export const SUPABASE_PIN_ENV = 'BROWSER_SUPABASE_URL';

/** Normalize a Supabase project URL to its origin, or return null when it is not a plain HTTPS project URL. */
export function normalizeProjectUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 300) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '/') return null;
  return url.origin;
}

/** Read the pinned origin from the environment. Missing or malformed configuration returns null (fail closed). */
export function pinnedSupabaseOrigin(env = process.env) {
  const raw = env[SUPABASE_PIN_ENV];
  if (typeof raw !== 'string' || !raw.trim()) return null;
  return normalizeProjectUrl(raw.trim());
}
