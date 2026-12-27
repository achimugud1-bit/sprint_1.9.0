// Durable, user-owned session registry in the existing `browser_sessions` table.
// Every request uses the caller's own access token and the public anon key, so RLS applies.
// Responses from the database are never echoed in errors.
import { ApiError } from '../http/errors.mjs';

const TABLE = 'browser_sessions';
const REQUEST_TIMEOUT_MS = 10_000;
const STOPPABLE = 'in.(active,stopping,cleanup_failed)';

function assertIdentity(identity) {
  if (!identity?.userId || !identity.origin || !identity.anonKey || !identity.accessToken) {
    throw new ApiError('AUTH_REQUIRED', 'A verified cloud identity is required.');
  }
}

export function createSupabaseRegistry({ fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  async function request(identity, query = '', init = {}) {
    assertIdentity(identity);
    const url = `${new URL(identity.origin).origin}/rest/v1/${TABLE}${query ? `?${query}` : ''}`;
    let response;
    try {
      response = await fetchImpl(url, {
        ...init,
        headers: {
          apikey: identity.anonKey,
          authorization: `Bearer ${identity.accessToken}`,
          'content-type': 'application/json',
          ...init.headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new ApiError(timedOut ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE',
        'Browser session registry is unavailable. Try again shortly.', { cause: error });
    }
    if (!response.ok) {
      throw new ApiError('UPSTREAM_UNAVAILABLE', 'Browser session registry is unavailable. Try again shortly.');
    }
    if (response.status === 204) return [];
    const rows = await response.json().catch(() => null);
    if (!Array.isArray(rows)) {
      throw new ApiError('UPSTREAM_UNAVAILABLE', 'Browser session registry returned an invalid response.');
    }
    return rows;
  }

  function ownedQuery(identity, sessionId, status, select = 'session_id,user_id,status') {
    return new URLSearchParams({
      select,
      user_id: `eq.${identity.userId}`,
      session_id: `eq.${sessionId}`,
      status,
      limit: '1',
    }).toString();
  }

  return {
    async register(identity, sessionId) {
      if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 255) {
        throw new ApiError('UPSTREAM_UNAVAILABLE', 'The hosted browser returned an invalid session ID.');
      }
      await request(identity, '', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ user_id: identity.userId, session_id: sessionId, status: 'active' }),
      });
    },

    async setStatus(identity, sessionId, status) {
      if (!['stopping', 'stopped', 'cleanup_failed'].includes(status)) {
        throw new ApiError('INTERNAL_ERROR', 'Invalid browser session status transition.');
      }
      const query = new URLSearchParams({
        user_id: `eq.${identity.userId}`,
        session_id: `eq.${sessionId}`,
        select: 'session_id',
      });
      const now = new Date().toISOString();
      const rows = await request(identity, query.toString(), {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ status, updated_at: now, ...(status === 'stopped' ? { ended_at: now } : {}) }),
      });
      if (rows.length !== 1) {
        throw new ApiError('UPSTREAM_UNAVAILABLE', 'The browser session ownership record could not be updated.');
      }
    },

    async listOwned(identity) {
      const query = new URLSearchParams({
        select: 'session_id,status',
        user_id: `eq.${identity.userId}`,
        status: STOPPABLE,
        order: 'created_at.asc',
      });
      return request(identity, query.toString());
    },

    async getOwnedActive(identity, sessionId) {
      if (!sessionId) return null;
      return (await request(identity, ownedQuery(identity, sessionId, 'eq.active')))[0] ?? null;
    },

    async getOwnedStoppable(identity, sessionId) {
      if (!sessionId) return null;
      return (await request(identity, ownedQuery(identity, sessionId, STOPPABLE)))[0] ?? null;
    },

    async getOwnedAny(identity, sessionId) {
      if (!sessionId) return null;
      return (await request(identity, ownedQuery(identity, sessionId, 'in.(active,stopping,cleanup_failed,stopped)')))[0] ?? null;
    },
  };
}
