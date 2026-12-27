import { db, enqueue, type MoneyRow } from '../../../lib/db';

export function listMoneyRows(): Promise<MoneyRow[]> {
  return db.money.toArray();
}

export async function insertMoneyRow(row: MoneyRow): Promise<void> {
  await db.transaction('rw', db.money, db.outbox, async () => {
    await db.money.put(row);
    await enqueue('money', 'upsert', row.id, row);
  });
}

/** The updater runs inside the same transaction as the row and outbox write. */
export async function updateMoneyRow(
  id: string,
  update: (current: MoneyRow) => MoneyRow,
): Promise<MoneyRow> {
  return db.transaction('rw', db.money, db.outbox, async () => {
    const current = await db.money.get(id);
    if (!current) throw new Error('This money entry is no longer available.');
    const row = update(current);
    if (row.id !== id) throw new Error('A money update cannot change its record ID.');
    await db.money.put(row);
    await enqueue('money', 'upsert', id, row);
    return row;
  });
}

export async function deleteMoneyRow(id: string): Promise<void> {
  await db.transaction('rw', db.money, db.outbox, async () => {
    await db.money.delete(id);
    await enqueue('money', 'delete', id, { id });
  });
}
