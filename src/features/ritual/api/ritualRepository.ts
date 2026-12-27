import { db, enqueue, type RitualRow } from '../../../lib/db';

export function listRitualRows(): Promise<RitualRow[]> {
  return db.rituals.toArray();
}

/** Saves only against the expected revision, preventing stale checkpoint edits. */
export async function saveRitualRow(
  input: RitualRow,
  expectedUpdatedAt?: number | null,
  now = Date.now(),
): Promise<RitualRow | null> {
  return db.transaction('rw', db.rituals, db.outbox, async () => {
    const current = await db.rituals.get(input.week);
    if (expectedUpdatedAt !== undefined && (current?.updatedAt ?? null) !== expectedUpdatedAt) return null;
    const row: RitualRow = {
      ...input,
      updatedAt: Math.max(now, (current?.updatedAt ?? 0) + 1),
    };
    await db.rituals.put(row);
    await enqueue('rituals', 'upsert', String(row.week), row);
    return row;
  });
}
