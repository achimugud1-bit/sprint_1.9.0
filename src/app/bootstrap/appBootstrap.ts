import { invalidateSync, runSync, startSyncLoop } from '../../lib/sync';
import { onAuthChange, onSupabaseConfigChange } from '../../lib/supabase';
import { useStore } from '../../store/useStore';

/**
 * Starts account-aware sync services after local hydration.
 * Returns a cleanup function suitable for a React effect.
 */
export function startApplicationServices(hydrate: () => Promise<void>): () => void {
  let stopLoop: (() => void) | undefined;
  let unsubscribeAuth: (() => void) | undefined;

  const stop = () => {
    unsubscribeAuth?.();
    stopLoop?.();
    invalidateSync();
  };

  const connect = () => {
    stop();
    useStore.getState().setAuth(null);
    let priorUid: string | null | undefined;

    stopLoop = startSyncLoop((report) => {
      if (report.state === 'ok' || report.state === 'error') {
        void hydrate().catch(() => {});
      }
    });

    unsubscribeAuth = onAuthChange((email, uid) => {
      useStore.getState().setAuth(email);
      if (priorUid === uid) return;
      if (priorUid !== undefined) invalidateSync();
      priorUid = uid;
      void runSync();
    });
  };

  const unsubscribeConfig = onSupabaseConfigChange(connect);
  connect();

  return () => {
    unsubscribeConfig();
    stop();
  };
}
