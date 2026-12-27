/** Stop one already-authorized provider session without letting registry writes block it. */
export async function stopProviderSession({ identity, sessionId, updateStatus, stopProvider, closeLocal = async () => {} }) {
  // Both ordinary stops and orphan cleanup deliberately share this ordering.
  await updateStatus(identity, sessionId, 'stopping').catch(() => {});
  await closeLocal().catch(() => {});
  const stopped = await stopProvider().catch(() => false);
  if (stopped) {
    // A confirmed provider stop remains successful even if Supabase is unavailable.
    // registryUpdated tells the caller whether a retained marker is still needed.
    const registryUpdated = await updateStatus(identity, sessionId, 'stopped').then(() => true, () => false);
    return { stopped: true, registryUpdated };
  }
  await updateStatus(identity, sessionId, 'cleanup_failed').catch(() => {});
  return { stopped: false };
}
