// Session state machine: start, owner-checked resume, and idempotent stop.
// Local (process) state holds the live browser connection; the registry is the durable owner record.
// After a restart the local state is gone: an owned registry row then yields a clear 409,
// and the next start reclaims the orphan. Browser operations go through the `browser` port.
import { ApiError } from '../http/errors.mjs';
import { createRateLimiter } from '../limits/rate-limiter.mjs';

export const START_WINDOW_MS = 5_000;
export const START_HOUR_MS = 3_600_000;
export const DEFAULT_STARTS_PER_HOUR = 20;

/** Rules used for session starts when no limiter is injected. Keyed by user. */
export function sessionStartRules({ cooldownMs = START_WINDOW_MS, startsPerHour = DEFAULT_STARTS_PER_HOUR } = {}) {
  return {
    sessionStartCooldown: { limit: 1, windowMs: cooldownMs },
    sessionStartHourly: { limit: startsPerHour, windowMs: START_HOUR_MS },
  };
}

/** Any registry failure that is not already an ApiError becomes a retryable upstream error. */
function guardRegistry(registry) {
  return new Proxy(registry, {
    get(target, prop) {
      const value = target[prop];
      if (typeof value !== 'function') return value;
      return async (...args) => {
        try {
          return await value.apply(target, args);
        } catch (error) {
          if (error instanceof ApiError) throw error;
          throw new ApiError('UPSTREAM_UNAVAILABLE', 'Browser session registry is unavailable. Try again shortly.', { cause: error });
        }
      };
    },
  });
}

export function createSessionService({ registry: rawRegistry, provider, browser, clock = Date.now, logger = { warn() {}, info() {} }, limiter }) {
  const gate = limiter ?? createRateLimiter({ rules: sessionStartRules(), clock });
  const registry = guardRegistry(rawRegistry);
  const local = new Map(); // sessionId -> { id, userId, liveViewUrl, handle }
  const stopMarkers = new Set(); // `${userId}:${id}` after a provider-confirmed stop the registry did not record
  const startQueues = new Map();

  function markerKey(identity, id) {
    return `${identity.userId}:${id}`;
  }

  async function closeLocal(id) {
    const state = local.get(id);
    local.delete(id);
    if (state?.handle) await browser.close(state.handle).catch(() => {});
  }

  /**
   * Full stop of one owned provider session: stopping -> close local -> provider -> stopped.
   * Returns { registryUpdated }. A provider failure marks cleanup_failed and throws.
   */
  async function stopProvider(identity, id) {
    await registry.setStatus(identity, id, 'stopping').catch(() => {});
    await closeLocal(id);
    const stopped = await provider.stopSession(id).catch(() => false);
    if (!stopped) {
      await registry.setStatus(identity, id, 'cleanup_failed').catch(() => {});
      throw new ApiError('UPSTREAM_UNAVAILABLE',
        'The browser could not confirm that the session stopped. It has been marked for cleanup; retry the stop.');
    }
    try {
      await registry.setStatus(identity, id, 'stopped');
      return { registryUpdated: true };
    } catch {
      // Provider confirmed the stop; keep a marker so the registry is reconciled later without a second stop.
      stopMarkers.add(markerKey(identity, id));
      return { registryUpdated: false };
    }
  }

  /** Runs starts for one user one at a time, so two requests cannot both create a session. */
  function serializeStart(userId, task) {
    const previous = startQueues.get(userId) ?? Promise.resolve();
    const next = previous.then(task);
    // The stored tail never rejects, so a failed start cannot surface as an unhandled rejection.
    const tail = next.then(() => {}, () => {});
    startQueues.set(userId, tail);
    tail.then(() => {
      if (startQueues.get(userId) === tail) startQueues.delete(userId);
    });
    return next;
  }

  async function reclaimOrphans(identity) {
    const records = await registry.listOwned(identity).catch(() => []);
    for (const record of records) {
      if (local.get(record.session_id)?.userId === identity.userId) continue;
      if (stopMarkers.has(markerKey(identity, record.session_id))) {
        await registry.setStatus(identity, record.session_id, 'stopped').catch(() => {});
        stopMarkers.delete(markerKey(identity, record.session_id));
        continue;
      }
      await stopProvider(identity, record.session_id).catch(() => {});
    }
  }

  async function startInner(identity) {
    const running = [...local.values()].find((s) => s.userId === identity.userId);
    if (running) {
      try {
        return { sessionId: running.id, liveViewUrl: running.liveViewUrl, page: await browser.inspect(running.handle) };
      } catch {
        await closeLocal(running.id);
      }
    }
    const cooldown = gate.consume('sessionStartCooldown', identity.userId);
    if (!cooldown.allowed) {
      throw new ApiError('RATE_LIMITED', 'Wait a few seconds before starting another browser session.', { retryAfterSeconds: cooldown.retryAfterSeconds });
    }
    const hourly = gate.consume('sessionStartHourly', identity.userId);
    if (!hourly.allowed) {
      throw new ApiError('RATE_LIMITED', 'Too many browser sessions were started recently. Try again later.', { retryAfterSeconds: hourly.retryAfterSeconds });
    }

    const profileId = await provider.findOrCreateProfile(identity.userId);
    await reclaimOrphans(identity);
    const created = await provider.createSession(profileId);
    if (!created.wsEndpoint || !created.liveUrl) {
      await provider.stopSession(created.id).catch(() => false);
      throw new ApiError('UPSTREAM_UNAVAILABLE', 'The hosted browser returned an incomplete session.');
    }
    try {
      await registry.register(identity, created.id);
    } catch (error) {
      // Not recorded as owned, so it must not stay running.
      const stopped = await provider.stopSession(created.id).catch(() => false);
      logger.warn('session.register_failed', { stopped });
      throw error instanceof ApiError ? error : new ApiError('UPSTREAM_UNAVAILABLE', 'Could not record the browser session.');
    }
    const handle = await browser.connect({ sessionId: created.id, wsEndpoint: created.wsEndpoint });
    const state = { id: created.id, userId: identity.userId, liveViewUrl: created.liveUrl, handle };
    local.set(created.id, state);
    return {
      sessionId: created.id,
      liveViewUrl: created.liveUrl,
      page: await browser.inspect(handle),
    };
  }


  /** Owner check plus live connection. Used by get and by browser actions. */
  async function ownedLocal(identity, id) {
    const row = await registry.getOwnedActive(identity, id);
    if (!row) {
      // A session that is still owned but mid-stop (or failed to stop) may still be running at the provider.
      // That is a state conflict the user can resolve by stopping it, not a missing session.
      const stoppable = await registry.getOwnedStoppable(identity, id);
      if (stoppable) {
        throw new ApiError('SESSION_STATE_CONFLICT', 'This browser session is being stopped or could not be stopped. Stop it to clean up, then start a new one.');
      }
      throw new ApiError('SESSION_NOT_FOUND', 'Browser session not found or no longer active.');
    }
    const state = local.get(id);
    if (!state || state.userId !== identity.userId) {
      throw new ApiError('SESSION_STATE_CONFLICT',
        'This browser session was interrupted by a service restart. Start a new one.');
    }
    return state;
  }

  return {
    ownedLocal,

    /** Start or return the caller's active session. Always 201, as before. */
    async start(identity) {
      const body = await serializeStart(identity.userId, () => startInner(identity));
      return { status: 201, body };
    },

    /** Owner-checked resume. Missing or foreign sessions are indistinguishable (404). */
    async get(identity, id) {
      const state = await ownedLocal(identity, id);
      const liveViewUrl = await provider.getLiveUrl(id);
      state.liveViewUrl = liveViewUrl;
      return { body: { sessionId: id, liveViewUrl, page: await browser.inspect(state.handle) } };
    },

    /** Stop only the caller's session. Repeating a completed stop returns alreadyStopped. */
    async stop(identity, id) {
      if (stopMarkers.has(markerKey(identity, id))) {
        // The provider already confirmed this stop. Only reconcile the registry; never stop again.
        // Keep the marker until the registry actually agrees, so a retry can finish the job.
        const row = await registry.getOwnedAny(identity, id);
        if (row && row.status !== 'stopped') await registry.setStatus(identity, id, 'stopped');
        stopMarkers.delete(markerKey(identity, id));
        return { body: { ok: true, alreadyStopped: true } };
      }
      const row = await registry.getOwnedStoppable(identity, id);
      if (!row) {
        const any = await registry.getOwnedAny(identity, id);
        if (any?.status === 'stopped') return { body: { ok: true, alreadyStopped: true } };
        throw new ApiError('SESSION_NOT_FOUND', 'Browser session not found or no longer active.');
      }
      const { registryUpdated } = await stopProvider(identity, id);
      if (registryUpdated) return { body: { ok: true } };
      return {
        body: {
          ok: true,
          warning: 'The provider confirmed the stop, but the session record could not be updated. It will be marked stopped when the registry is available again.',
        },
      };
    },

    /** Test and diagnostics helper: number of live local connections. */
    get localCount() {
      return local.size;
    },
  };
}
