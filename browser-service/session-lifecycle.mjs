/** Shared, mockable lifecycle decisions used by the HTTP service and tests. */
export async function registerSessionSafely({ sessionId, register, stop }) {
  try {
    await register(sessionId);
    return { registered: true, stopped: false };
  } catch (registrationError) {
    const stopped = await stop(sessionId).then(Boolean).catch(() => false);
    return { registered: false, stopped, registrationError };
  }
}

/** Process every owned orphan independently; one bad record never aborts later cleanup. */
export async function cleanupOwnedRecords({ records, isLocallyTracked, stopRecord }) {
  let failed = 0;
  for (const record of records) {
    const id = record?.session_id;
    if (typeof id !== 'string' || !id || isLocallyTracked(record)) continue;
    try {
      const stopped = await stopRecord(record);
      if (!stopped) failed += 1;
    } catch {
      failed += 1;
    }
  }
  return failed;
}

/**
 * Drop markers for this user whose session is no longer listed as needing reconciliation.
 * Call only with a successfully fetched record list: an unlisted session is either
 * already stopped or absent from the registry, so its marker has nothing left to fix.
 */
export function pruneStaleMarkers({ userId, records, stoppedStore }) {
  const listed = new Set(records.map((record) => record?.session_id).filter((id) => typeof id === 'string'));
  const prefix = `${userId}:`;
  let removed = 0;
  for (const key of [...stoppedStore.keys()]) {
    if (key.startsWith(prefix) && !listed.has(key.slice(prefix.length))) {
      stoppedStore.delete(key);
      removed += 1;
    }
  }
  return removed;
}

/** Resolve stop ownership. Registry outages permit only a matching in-memory owner. */
export async function resolveOwnedStop({ identity, sessionId, lookup, getLocal }) {
  let record;
  let registryUnavailable = false;
  try {
    record = await lookup(identity, sessionId);
  } catch (error) {
    const local = getLocal(sessionId);
    if (!local || local.userId !== identity.userId) throw error;
    registryUnavailable = true;
  }
  const state = getLocal(sessionId);
  if (!registryUnavailable && (!record || record.user_id !== identity.userId
    || !['active', 'stopping', 'cleanup_failed'].includes(record.status))) {
    throw Object.assign(new Error('Browser session not found or not owned by this account.'), { status: 404 });
  }
  if (!registryUnavailable && state && state.userId !== identity.userId) {
    throw Object.assign(new Error('Browser session not found or not owned by this account.'), { status: 404 });
  }
  return { state, registryUnavailable };
}

/** Log only elapsed time for browser actions; never log action inputs or page data. */
export function logBrowserActionDuration(log, elapsedMs) {
  log(`browser action ${Math.max(0, Number(elapsedMs) || 0)} ms`);
}
