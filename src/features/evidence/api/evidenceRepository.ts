import { db, enqueue } from '../../../lib/db';

export async function listEvidenceRows() {
  return db.evidence.toArray();
}

/** Metadata, local blob, and sync tombstone are removed atomically. */
export async function deleteEvidenceRow(id: string): Promise<void> {
  await db.transaction('rw', db.evidence, db.blobs, db.outbox, async () => {
    await db.evidence.delete(id);
    await db.blobs.delete(id);
    await enqueue('evidence', 'delete', id, { id });
  });
}
