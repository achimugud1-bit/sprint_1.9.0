import Dexie, { Table } from 'dexie';

export interface TaskCompletionRow { taskId: string; done: boolean; doneAt: number | null; updatedAt: number }
export interface TouchRow {
  id: string; date: string; channel: string; target: string; observation: string;
  sent: boolean; reply: boolean; hired: boolean; amount: number | null; received: boolean;
  status: string; notes: string; updatedAt: number;
}
export interface MoneyRow {
  id: string; job: string; platform: string; gross: number; feePct: number; net: number;
  deliveredDate: string | null; receivedDate: string | null; status: string;
  notes: string; updatedAt: number;
}
export interface RitualRow {
  week: number; touchesCount: number; repliesCount: number; hiresCount: number;
  receivedTotal: number; workedMost: string; wastedMost: string; nextChannelMix: string;
  updatedAt: number;
}
export interface EvidenceRow {
  id: string; dayN: number; taskId: string; slotId: string; filename: string;
  targetPath: string; storagePath: string | null; size: number; mime: string;
  mode: 'folder' | 'queue' | 'download'; filed: boolean; createdAt: number; updatedAt: number;
}
export interface GuideRow {
  dayN: number; title: string; raw: string;
  sections: { id: string; title: string; body: string; taskId?: string }[];
  updatedAt: number;
}
export interface OutboxRow { seq?: number; tbl: string; op: string; rowId: string; payload: string; updatedAt: number; synced: boolean }
export interface KvRow { key: string; value: unknown }
export interface EvidenceBlob { id: string; data: Blob; updatedAt?: number; objectId?: string }

class SprintDB extends Dexie {
  taskCompletion!: Table<TaskCompletionRow, string>;
  touches!: Table<TouchRow, string>;
  money!: Table<MoneyRow, string>;
  rituals!: Table<RitualRow, number>;
  evidence!: Table<EvidenceRow, string>;
  guides!: Table<GuideRow, number>;
  outbox!: Table<OutboxRow, number>;
  kv!: Table<KvRow, string>;
  blobs!: Table<EvidenceBlob, string>;

  constructor() {
    super('sprint-command');
    this.version(1).stores({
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
    // IndexedDB cannot index boolean keys. Keep the existing data and remove
    // the two misleading indexes; callers filter the actual boolean values.
    this.version(2).stores({ evidence: 'id, dayN, updatedAt', outbox: '++seq, updatedAt' }).upgrade(async (tx) => {
      const blobs = await tx.table<EvidenceBlob, string>('blobs').toArray();
      const evidence = tx.table<EvidenceRow, string>('evidence');
      for (const blob of blobs) {
        const row = await evidence.get(blob.id);
        if (row?.mode === 'queue' && !row.storagePath && blob.updatedAt === undefined && row.size === blob.data.size) {
          await tx.table<EvidenceBlob, string>('blobs').update(blob.id, { updatedAt: row.updatedAt });
        }
      }
    });
  }
}

export const db = new SprintDB();

export function newId(): string {
  return crypto.randomUUID();
}

export async function enqueue(tbl: string, op: string, rowId: string, payload: unknown): Promise<void> {
  await db.outbox.add({ tbl, op, rowId, payload: JSON.stringify(payload), updatedAt: Date.now(), synced: false });
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('sc:outbox'));
}
