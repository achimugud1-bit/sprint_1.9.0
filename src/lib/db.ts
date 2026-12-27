import Dexie, { type Table } from 'dexie';
import { registerSprintDatabaseSchema } from './dbMigrations.mjs';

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
  declare taskCompletion: Table<TaskCompletionRow, string>;
  declare touches: Table<TouchRow, string>;
  declare money: Table<MoneyRow, string>;
  declare rituals: Table<RitualRow, number>;
  declare evidence: Table<EvidenceRow, string>;
  declare guides: Table<GuideRow, number>;
  declare outbox: Table<OutboxRow, number>;
  declare kv: Table<KvRow, string>;
  declare blobs: Table<EvidenceBlob, string>;

  constructor() {
    super('sprint-command');
    registerSprintDatabaseSchema(this);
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
