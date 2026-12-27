/**
 * Keep the persisted Dexie schema and its upgrades in a small, testable module.
 * The database name and all existing stores remain unchanged.
 */
export async function migrateSprintDatabaseV1ToV2(transaction) {
  const blobTable = transaction.table('blobs');
  const evidenceTable = transaction.table('evidence');
  const blobs = await blobTable.toArray();

  for (const blob of blobs) {
    const row = await evidenceTable.get(blob.id);
    if (row?.mode === 'queue' && !row.storagePath && blob.updatedAt === undefined && row.size === blob.data.size) {
      await blobTable.update(blob.id, { updatedAt: row.updatedAt });
    }
  }
}

export function registerSprintDatabaseSchema(database) {
  database.version(1).stores({
    taskCompletion: 'taskId, updatedAt',
    touches: 'id, date, status, updatedAt',
    money: 'id, status, updatedAt',
    rituals: 'week, updatedAt',
    evidence: 'id, dayN, filed, updatedAt',
    guides: 'dayN, updatedAt',
    outbox: '++seq, synced, updatedAt',
    kv: 'key',
    blobs: 'id',
  });

  // IndexedDB cannot index boolean keys. Keep the existing records and remove
  // the two misleading indexes; callers filter the actual boolean values.
  database.version(2)
    .stores({ evidence: 'id, dayN, updatedAt', outbox: '++seq, updatedAt' })
    .upgrade(migrateSprintDatabaseV1ToV2);
}
