// CORS: only exact configured origins are reflected. No wildcard.

export function decideCors(requestOrigin, allowedOrigins) {
  if (!requestOrigin) return { allowed: true, headers: {} };
  if (!allowedOrigins.includes(requestOrigin)) {
    return { allowed: false, headers: {} };
  }
  return {
    allowed: true,
    headers: {
      'Access-Control-Allow-Origin': requestOrigin,
      'Access-Control-Allow-Credentials': 'false',
      Vary: 'Origin',
    },
  };
}
