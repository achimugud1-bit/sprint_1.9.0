const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** Return a normalized, safe Markdown href or null for a disallowed destination. */
export function safeMarkdownHref(candidate, base) {
  if (typeof candidate !== 'string') return null;
  const raw = candidate.trim();
  if (!raw || CONTROL_CHARACTERS.test(raw)) return null;

  const fallbackBase = 'https://sprint-command.invalid/';
  const resolvedBase = base || (typeof window !== 'undefined' ? window.location.href : fallbackBase);

  try {
    const parsed = new URL(raw, resolvedBase);
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) return null;
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && (parsed.username.length > 0 || parsed.password.length > 0)) return null;
    if (parsed.protocol === 'mailto:' && !parsed.pathname) return null;

    const origin = new URL(resolvedBase).origin;
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin === origin) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}` || '/';
    }
    return parsed.href;
  } catch {
    return null;
  }
}
