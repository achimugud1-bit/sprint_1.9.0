import { db, enqueue, type TouchRow } from '../../../lib/db';

export function listTouchRows(): Promise<TouchRow[]> {
  return db.touches.toArray();
}

export async function insertTouchRow(
  input: Omit<TouchRow, 'updatedAt'>,
  now = Date.now(),
): Promise<TouchRow> {
  const row: TouchRow = { ...input, updatedAt: now };
  await db.transaction('rw', db.touches, db.outbox, async () => {
    await db.touches.put(row);
    await enqueue('touches', 'upsert', row.id, row);
  });
  return row;
}

/** The updater runs inside the same transaction as the row and outbox write. */
export async function updateTouchRow(
  id: string,
  update: (current: TouchRow) => TouchRow,
): Promise<TouchRow> {
  return db.transaction('rw', db.touches, db.outbox, async () => {
    const current = await db.touches.get(id);
    if (!current) throw new Error('This outreach entry is no longer available.');
    const row = update(current);
    if (row.id !== id) throw new Error('An outreach update cannot change its record ID.');
    await db.touches.put(row);
    await enqueue('touches', 'upsert', id, row);
    return row;
  });
}

export async function deleteTouchRow(id: string): Promise<void> {
  await db.transaction('rw', db.touches, db.outbox, async () => {
    await db.touches.delete(id);
    await enqueue('touches', 'delete', id, { id });
  });
}
