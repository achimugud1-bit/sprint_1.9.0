import { db, enqueue, type GuideRow } from '../../../../lib/db';

export function listGuideRows(): Promise<GuideRow[]> {
  return db.guides.toArray();
}

export async function saveGuideRow(row: GuideRow): Promise<void> {
  await db.transaction('rw', db.guides, db.outbox, async () => {
    await db.guides.put(row);
    await enqueue('guides', 'upsert', String(row.dayN), row);
  });
}

/** Seed only when no local or synced version exists; never replace user content. */
export async function seedGuideRowIfMissing(row: GuideRow): Promise<GuideRow> {
  return db.transaction('rw', db.guides, db.outbox, async () => {
    const current = await db.guides.get(row.dayN);
    if (current) return current;
    await db.guides.put(row);
    await enqueue('guides', 'upsert', String(row.dayN), row);
    return row;
  });
}
