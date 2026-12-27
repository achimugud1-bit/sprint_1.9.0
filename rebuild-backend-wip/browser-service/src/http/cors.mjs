// CORS: only exact configured origins are reflected. No wildcard.
// Like the existing service, a request without an allowed Origin is refused on API routes.

export function decideCors(requestOrigin, allowedOrigins) {
  if (typeof requestOrigin !== 'string' || !requestOrigin || !allowedOrigins.includes(requestOrigin)) {
    return { allowed: false, headers: {} };
  }
  return {
    allowed: true,
    headers: {
      'access-control-allow-origin': requestOrigin,
      'access-control-allow-headers': 'authorization,content-type,x-supabase-project,x-supabase-anon-key,x-request-id',
      'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
      'access-control-max-age': '600',
      vary: 'Origin',
    },
  };
}
