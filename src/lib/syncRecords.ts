import type { EvidenceBlob, EvidenceRow } from './db';

export const CLOUD_TABLES = {
  taskCompletion: 'task_completion', touches: 'touches', money: 'money', rituals: 'rituals',
  evidence: 'evidence', settings: 'settings', guides: 'guides', aiChats: 'ai_chats',
} as const;
export type LocalSyncTable = keyof typeof CLOUD_TABLES;
export const hasCloudTable = (name: string): name is LocalSyncTable => Object.prototype.hasOwnProperty.call(CLOUD_TABLES, name);

const FIELDS: Record<LocalSyncTable, Record<string, string>> = {
  taskCompletion: { taskId: 'task_id', done: 'done' },
  touches: { id: 'id', date: 'date', channel: 'channel', target: 'target', observation: 'observation', sent: 'sent', reply: 'reply', hired: 'hired', amount: 'amount', received: 'received', status: 'status', notes: 'notes' },
  money: { id: 'id', job: 'job', platform: 'platform', gross: 'gross', feePct: 'fee_pct', net: 'net', deliveredDate: 'delivered_date', receivedDate: 'received_date', status: 'status', notes: 'notes' },
  rituals: { week: 'week', touchesCount: 'touches_count', repliesCount: 'replies_count', hiresCount: 'hires_count', receivedTotal: 'received_total', workedMost: 'worked_most', wastedMost: 'wasted_most', nextChannelMix: 'next_channel_mix' },
  evidence: { id: 'id', dayN: 'day_n', taskId: 'task_id', slotId: 'slot_id', filename: 'filename', targetPath: 'target_path', storagePath: 'storage_path', size: 'size', mime: 'mime', mode: 'mode', filed: 'filed' },
  // Folder permissions, names and destination paths are device-specific.
  settings: { clearance: 'clearance', clearanceDate: 'clearance_date', scenario: 'scenario', muted: 'muted' },
  guides: { dayN: 'day_n', title: 'title', raw: 'raw', sections: 'sections' },
  aiChats: { id: 'chat_id', title: 'title', pinned: 'pinned', messages: 'messages' },
};

export function toCloudRecord(table: LocalSyncTable, payload: Record<string, unknown>, queuedAt: number) {
  const body: Record<string, unknown> = {};
  for (const [local, remote] of Object.entries(FIELDS[table])) {
    if (payload[local] !== undefined) body[remote] = payload[local];
  }
  body.updated_at = new Date(typeof payload.updatedAt === 'number' ? payload.updatedAt : queuedAt).toISOString();
  if (table === 'taskCompletion') body.done_at = typeof payload.doneAt === 'number' ? new Date(payload.doneAt).toISOString() : null;
  if ((table === 'evidence' || table === 'aiChats') && typeof payload.createdAt === 'number') body.created_at = new Date(payload.createdAt).toISOString();
  if (table === 'aiChats') body.pinned = !!payload.pinned;
  return body;
}

export function matchesEvidenceVersion(row: EvidenceRow, blob: EvidenceBlob | undefined): blob is EvidenceBlob {
  return !!blob && blob.updatedAt === row.updatedAt && blob.data.size === row.size;
}

export function evidenceObjectPath(uid: string, row: Pick<EvidenceRow, 'dayN' | 'slotId' | 'filename'>, objectId: string): string {
  const segment = (value: string) => value.normalize('NFC').replace(/[^a-z\d._-]/gi, '_').replace(/^\.+/, '').slice(0, 180) || 'evidence';
  return `${uid}/${row.dayN}/${segment(row.slotId)}/${segment(objectId)}/${segment(row.filename)}`;
}

export function revisionTime(value: unknown): number {
  const date = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(date) ? date : -1;
}
