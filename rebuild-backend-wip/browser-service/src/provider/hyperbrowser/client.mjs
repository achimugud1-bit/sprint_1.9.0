// Hyperbrowser provider adapter. The API key stays server-side and is never logged or returned.
// Writes (create, stop) are never retried automatically: a retry could start a second session.
import { createHash } from 'node:crypto';
import { ApiError } from '../../http/errors.mjs';

const API = 'https://api.hyperbrowser.ai';
const SESSION_MINUTES = 20;

/** One saved browser profile per signed-in user. The name is derived from the user ID and survives restarts. */
export function profileNameFor(userId) {
  return `sprint-command-${createHash('sha256').update(userId).digest('hex').slice(0, 24)}`;
}

export function sessionCreateBody(profileId) {
  return JSON.stringify({
    timeoutMinutes: SESSION_MINUTES,
    saveDownloads: true,
    viewOnlyLiveView: false,
    adblock: true,
    screen: { width: 1280, height: 800 },
    profile: { id: profileId, persistChanges: true },
  });
}

export function createHyperbrowserClient({ apiKey, fetchImpl = fetch, timeoutMs = 20_000, baseUrl = API }) {
  const profileCache = new Map();

  async function call(path, { method = 'GET', body, timeout = timeoutMs } = {}) {
    if (!apiKey) throw new ApiError('SERVICE_MISCONFIGURED', 'Browser service is not configured.');
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        // Only string bodies are JSON. FormData sets its own multipart content-type.
        headers: { 'x-api-key': apiKey, ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}) },
        body,
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new ApiError(timedOut ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE',
        'The hosted browser service did not respond. Try again shortly.', { cause: error });
    }
    return response;
  }

  async function json(response, message) {
    const data = await response.json().catch(() => null);
    if (!data || typeof data !== 'object') {
      throw new ApiError('UPSTREAM_UNAVAILABLE', message);
    }
    return data;
  }

  return {
    /** Finds or creates the user's saved profile. A failed lookup never creates a second profile. */
    async findOrCreateProfile(userId) {
      if (profileCache.has(userId)) return profileCache.get(userId);
      const name = profileNameFor(userId);
      const listed = await call(`/api/profiles?name=${encodeURIComponent(name)}&limit=10`);
      if (!listed.ok) {
        throw new ApiError('UPSTREAM_UNAVAILABLE', 'Could not load your saved browser logins. Try again shortly.');
      }
      const found = (await json(listed, 'Saved browser logins are unavailable.')).profiles?.find((p) => p.name === name);
      let id = found?.id;
      if (!id) {
        const created = await call('/api/profile', { method: 'POST', body: JSON.stringify({ name }) });
        if (!created.ok) {
          throw new ApiError('UPSTREAM_UNAVAILABLE', 'Could not create saved browser logins. Check Hyperbrowser setup.');
        }
        id = (await json(created, 'Saved browser logins returned an incomplete profile.')).id;
      }
      if (typeof id !== 'string' || !id) {
        throw new ApiError('UPSTREAM_UNAVAILABLE', 'Saved browser logins returned an incomplete profile.');
      }
      profileCache.set(userId, id);
      return id;
    },

    /** Single attempt, no retry. Returns { id, wsEndpoint, liveUrl } as reported (may be incomplete). */
    async createSession(profileId) {
      const response = await call('/api/session', { method: 'POST', body: sessionCreateBody(profileId) });
      if (!response.ok) {
        throw new ApiError('UPSTREAM_UNAVAILABLE', 'Could not start the hosted browser. Check Hyperbrowser setup and usage limits.');
      }
      const session = await json(response, 'The hosted browser returned an invalid session response.');
      if (typeof session.id !== 'string' || !session.id) {
        throw new ApiError('UPSTREAM_UNAVAILABLE', 'The hosted browser returned an invalid session ID.');
      }
      return { id: session.id, wsEndpoint: session.wsEndpoint, liveUrl: session.liveUrl };
    },

    async getLiveUrl(sessionId) {
      const response = await call(`/api/session/${encodeURIComponent(sessionId)}?liveViewTtlSeconds=86400`, { timeout: 8000 });
      if (!response.ok) throw new ApiError('UPSTREAM_UNAVAILABLE', 'Could not get the live browser view.');
      const live = await json(response, 'Could not get the live browser view.');
      if (live.status !== 'active' || typeof live.liveUrl !== 'string') {
        throw new ApiError('SESSION_STATE_CONFLICT', 'The browser session is no longer active. Stop it and start a new one.');
      }
      return live.liveUrl;
    },

    /** Download archive status: { status, downloadsUrl? }. Read-only. */
    async downloadsStatus(sessionId) {
      const response = await call(`/api/session/${encodeURIComponent(sessionId)}/downloads-url`, { timeout: 12_000 });
      if (!response.ok) throw new ApiError('UPSTREAM_UNAVAILABLE', 'Could not check files downloaded in this browser session.');
      return json(response, 'Could not check files downloaded in this browser session.');
    },

    /**
     * Uploads one file to the provider. Non-idempotent: never retried.
     * Returns the provider's remote path when it reports one.
     */
    async uploadFile(sessionId, { name, mimeType, bytes }) {
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: mimeType }), name);
      const response = await call(`/api/session/${encodeURIComponent(sessionId)}/uploads`, { method: 'POST', body: form, timeout: 60_000 });
      if (!response.ok) {
        throw new ApiError('UPSTREAM_UNAVAILABLE', 'The file could not be transferred to the hosted browser. Check Hyperbrowser upload limits and try again.');
      }
      const uploaded = await response.json().catch(() => ({}));
      return typeof uploaded.filePath === 'string' && uploaded.filePath.length <= 300 ? uploaded.filePath : null;
    },

    /** Returns true only when the provider confirms the stop. */
    async stopSession(sessionId) {
      const response = await call(`/api/session/${encodeURIComponent(sessionId)}/stop`, { method: 'PUT', timeout: 8000 });
      return response.ok;
    },
  };
}
