const TABLE = 'browser_sessions';
const REQUEST_TIMEOUT_MS = 10_000;

function validateIdentity(identity) {
  if (
    !identity
    || typeof identity.userId !== 'string'
    || !identity.userId
    || typeof identity.origin !== 'string'
    || typeof identity.anonKey !== 'string'
    || !identity.anonKey
    || typeof identity.accessToken !== 'string'
    || !identity.accessToken
  ) {
    throw new Error('A verified cloud identity is required for browser session registry access.');
  }
}

function registryUrl(identity, query = '') {
  const origin = new URL(identity.origin);
  if (origin.protocol !== 'https:' || origin.origin !== identity.origin) {
    throw new Error('The cloud project URL is invalid.');
  }
  return `${origin.origin}/rest/v1/${TABLE}${query ? `?${query}` : ''}`;
}

async function registryRequest(identity, query = '', init = {}) {
  validateIdentity(identity);
  const response = await fetch(registryUrl(identity, query), {
    ...init,
    headers: {
      apikey: identity.anonKey,
      authorization: `Bearer ${identity.accessToken}`,
      'content-type': 'application/json',
      ...init.headers,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    // Do not include provider/database response bodies: they may contain private data.
    throw new Error(`Browser session registry request failed (${response.status}).`);
  }
  if (response.status === 204) return [];
  return response.json().catch(() => []);
}

export async function registerSession(identity, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 255) {
    throw new Error('The hosted browser returned an invalid session ID.');
  }
  await registryRequest(identity, '', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      user_id: identity.userId,
      session_id: sessionId,
      status: 'active',
    }),
  });
}

export async function updateSessionStatus(identity, sessionId, status) {
  if (!['stopping', 'stopped', 'cleanup_failed'].includes(status)) {
    throw new Error('Invalid browser session status transition.');
  }
  const query = new URLSearchParams({
    user_id: `eq.${identity.userId}`,
    session_id: `eq.${sessionId}`,
    select: 'session_id',
  });
  const now = new Date().toISOString();
  const patch = {
    status,
    updated_at: now,
    ...(status === 'stopped' ? { ended_at: now } : {}),
  };
  const rows = await registryRequest(identity, query.toString(), {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(patch),
  });
  if (!Array.isArray(rows) || rows.length !== 1) {
    throw new Error('The browser session ownership record could not be updated.');
  }
}

export async function listOwnedActiveSessions(identity) {
  const query = new URLSearchParams({
    select: 'session_id,status',
    user_id: `eq.${identity.userId}`,
    status: 'in.(active,stopping,cleanup_failed)',
    order: 'created_at.asc',
  });
  const rows = await registryRequest(identity, query.toString());
  if (!Array.isArray(rows)) throw new Error('The browser session registry returned an invalid response.');
  return rows;
}

/** Fetch exactly one owned, currently active session. RLS and the explicit user filter both apply. */
export async function getOwnedActiveSession(identity, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  const query = new URLSearchParams({
    select: 'session_id,user_id,status',
    user_id: `eq.${identity.userId}`,
    session_id: `eq.${sessionId}`,
    status: 'eq.active',
    limit: '1',
  });
  const rows = await registryRequest(identity, query.toString());
  if (!Array.isArray(rows)) throw new Error('The browser session registry returned an invalid response.');
  return rows[0] ?? null;
}


/** Fetch one owned row in a stoppable state, including cleanup_failed retries. */
export async function getOwnedSession(identity, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  const query = new URLSearchParams({
    select: 'session_id,user_id,status',
    user_id: `eq.${identity.userId}`,
    session_id: `eq.${sessionId}`,
    status: 'in.(active,stopping,cleanup_failed)',
    limit: '1',
  });
  const rows = await registryRequest(identity, query.toString());
  if (!Array.isArray(rows)) throw new Error('The browser session registry returned an invalid response.');
  return rows[0] ?? null;
}
