import { db, enqueue } from '../../../lib/db';
import type { Settings } from '../../../entities/user/model/settings';

/** Persists device settings while keeping shared settings on the existing sync outbox. */
export async function persistSettings(s: Settings, previous: Settings): Promise<void> {
  await db.transaction('rw', db.kv, db.outbox, async () => {
    await db.kv.put({ key: 'settings', value: s });
    if (s.clearance !== previous.clearance || s.clearanceDate !== previous.clearanceDate ||
      s.scenario !== previous.scenario || s.muted !== previous.muted) {
      const updatedAt = Date.now();
      await db.kv.put({ key: 'syncSettingsAt', value: updatedAt });
      await enqueue('settings', 'upsert', 'me', { ...s, updatedAt });
    }
  });
}

/** Read the current local settings snapshot without changing any legacy keys. */
export async function loadSettings(): Promise<Settings | null> {
  const row = await db.kv.get('settings');
  return row ? row.value as Settings : null;
}
