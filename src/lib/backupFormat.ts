import type { AiChat, AiMsg } from './aiChat';
import { isFolderKey, resolveFolderMap, validateFilename, validateFolderName } from './folderPaths';

export const BACKUP_APP = 'sprint-command';
export const BACKUP_VERSION = 2;
// Bound the memory needed for JSON parsing, base64 conversion and Android's file bridge.
export const MAX_BACKUP_BYTES = 96 * 1024 * 1024;
export const BACKUP_TOO_LARGE = 'This backup exceeds the 96 MiB JSON limit. Keep separate copies of large evidence files.';

export const TABLE_NAMES = ['taskCompletion', 'touches', 'money', 'rituals', 'evidence', 'guides'] as const;
export type TableName = (typeof TABLE_NAMES)[number];
export const KEY_FIELD: Record<TableName, string> = {
  taskCompletion: 'taskId', touches: 'id', money: 'id', rituals: 'week', evidence: 'id', guides: 'dayN',
};
const ROW_FIELDS: Record<TableName, readonly string[]> = {
  taskCompletion: ['taskId', 'done', 'doneAt', 'updatedAt'],
  touches: ['id', 'date', 'channel', 'target', 'observation', 'sent', 'reply', 'hired', 'amount', 'received', 'status', 'notes', 'updatedAt'],
  money: ['id', 'job', 'platform', 'gross', 'feePct', 'net', 'deliveredDate', 'receivedDate', 'status', 'notes', 'updatedAt'],
  rituals: ['week', 'touchesCount', 'repliesCount', 'hiresCount', 'receivedTotal', 'workedMost', 'wastedMost', 'nextChannelMix', 'updatedAt'],
  evidence: ['id', 'dayN', 'taskId', 'slotId', 'filename', 'size', 'mime', 'createdAt', 'updatedAt'],
  guides: ['dayN', 'title', 'raw', 'updatedAt'],
};

export type EvidenceRevision = { id: string; updatedAt: number; createdAt: number; filename: string; size: number };
export type BackupAttachment = EvidenceRevision & { sha256: string; base64: string };
export interface BackupFile {
  app: typeof BACKUP_APP;
  version: number;
  exportedAt: string;
  tables: Record<TableName, object[]>;
  settings: Record<string, unknown> | null;
  settingsUpdatedAt: number | null;
  attachments: BackupAttachment[];
  chats: AiChat[];
}

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue => typeof value === 'object' && value !== null && !Array.isArray(value);
const stamp = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;

function scalars(value: RecordValue, fields: readonly string[]): RecordValue {
  return Object.fromEntries(fields.flatMap((key) => {
    const v = value[key];
    return v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? [[key, v]] : [];
  }));
}

export function sanitizeSettings(value: unknown): RecordValue | null {
  if (!record(value)) return null;
  const settings: RecordValue = {};
  for (const key of ['clearance', 'muted']) if (typeof value[key] === 'boolean') settings[key] = value[key];
  if (value.clearanceDate === null || (typeof value.clearanceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.clearanceDate))) {
    settings.clearanceDate = value.clearanceDate;
  }
  if (value.scenario === 'A' || value.scenario === 'B' || value.scenario === 'C') settings.scenario = value.scenario;
  if (typeof value.rootName === 'string') {
    try { settings.rootName = validateFolderName(value.rootName); } catch { /* invalid legacy folder name */ }
  }
  if (record(value.folderMap)) {
    const folderMap = Object.fromEntries(Object.entries(value.folderMap).filter(([key, name]) => isFolderKey(key) && typeof name === 'string')) as Record<string, string>;
    try { resolveFolderMap(folderMap); settings.folderMap = folderMap; } catch { /* never restore an unsafe mapping */ }
  }
  return Object.keys(settings).length ? settings : null;
}

function portableRow(name: TableName, row: RecordValue, settings: BackupFile['settings']): RecordValue {
  const result = scalars(row, ROW_FIELDS[name]);
  if (name === 'guides') {
    result.sections = Array.isArray(row.sections) ? row.sections.filter(record).map((section) => scalars(section, ['id', 'title', 'body', 'taskId'])) : [];
  }
  if (name === 'evidence') {
    // A legacy path may include the old root name. Keep only a known category,
    // never a device's actual path/link, a cloud account path or a filed flag.
    const parts = typeof row.targetPath === 'string' ? row.targetPath.split('/') : [];
    const candidate = parts.length === 2 ? parts[0] : parts.length === 3 ? parts[1] : '';
    const map = record(settings?.folderMap) ? settings.folderMap : {};
    const category = isFolderKey(candidate) ? candidate : Object.keys(map).find((key) => map[key] === candidate) ?? '02-proof';
    Object.assign(result, { targetPath: `${category}/${row.filename}`, storagePath: null, mode: 'queue', filed: false });
  }
  return result;
}

/** Chat text only: no image bytes, document attachments, tool calls or live approvals. */
export function backupChat(chat: AiChat): AiChat {
  return {
    id: chat.id, title: chat.title, pinned: chat.pinned === true, createdAt: chat.createdAt, updatedAt: chat.updatedAt,
    messages: chat.messages.map((m): AiMsg => ({
      id: m.id, role: m.role, text: m.text, ts: m.ts,
      ...(m.hadImages || m.images?.length ? { hadImages: true } : {}),
      ...(m.error === true ? { error: true } : {}),
      ...(Array.isArray(m.chips) ? { chips: m.chips.filter((c) => c && typeof c.label === 'string' && typeof c.ok === 'boolean')
        .map((c) => ({ label: c.label, ok: c.ok, ...(typeof c.detail === 'string' ? { detail: c.detail } : {}) })) } : {}),
    })),
  };
}

export function buildBackup(
  tables: Record<TableName, readonly object[]>,
  settings: object | null,
  now: Date = new Date(),
  extra: Pick<BackupFile, 'attachments' | 'chats' | 'settingsUpdatedAt'> = { attachments: [], chats: [], settingsUpdatedAt: null },
): BackupFile {
  const prefs = sanitizeSettings(settings);
  return {
    app: BACKUP_APP, version: BACKUP_VERSION, exportedAt: now.toISOString(),
    tables: Object.fromEntries(TABLE_NAMES.map((name) => [name, tables[name].map((r) => portableRow(name, r as RecordValue, prefs))])) as BackupFile['tables'],
    settings: prefs,
    settingsUpdatedAt: stamp(extra.settingsUpdatedAt) ? extra.settingsUpdatedAt : null,
    attachments: extra.attachments.map(({ id, updatedAt, createdAt, filename, size, sha256, base64 }) => ({ id, updatedAt, createdAt, filename, size, sha256, base64 })),
    chats: extra.chats.map(backupChat),
  };
}

export function exceedsBackupSize(text: string): boolean {
  return text.length > MAX_BACKUP_BYTES || (text.length > MAX_BACKUP_BYTES / 3 && new Blob([text]).size > MAX_BACKUP_BYTES);
}

export function sameEvidenceRevision(a: EvidenceRevision | undefined, b: EvidenceRevision): boolean {
  return !!a && a.id === b.id && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt && a.filename === b.filename && a.size === b.size;
}

// Check canonical base64 in linear time without a deeply repeated regex or decoding an oversized payload.
function base64MatchesSize(value: unknown, size: number): value is string {
  if (typeof value !== 'string' || value.length !== 4 * Math.ceil(size / 3)) return false;
  const rem = size % 3;
  if (rem === 1) return /[AQgw]==$/.test(value) && !/[^a-z0-9+/]/i.test(value.slice(0, -2));
  if (rem === 2) return /[AEIMQUYcgkosw048]=$/.test(value) && !/[^a-z0-9+/]/i.test(value.slice(0, -1));
  return !/[^a-z0-9+/]/i.test(value);
}

export type ParseResult = { ok: true; backup: BackupFile } | { ok: false; error: string };

export function parseBackup(text: string): ParseResult {
  const bad = (error: string): ParseResult => ({ ok: false, error });
  if (exceedsBackupSize(text)) return bad(BACKUP_TOO_LARGE);
  let o: unknown;
  try { o = JSON.parse(text); } catch { return bad('This file is not valid JSON.'); }
  if (!record(o) || o.app !== BACKUP_APP) return bad('This is not a Sprint Command backup.');
  if (typeof o.version === 'number' && o.version > BACKUP_VERSION) return bad('This backup was made by a newer version of the app. Update the app first.');
  if (o.version !== 1 && o.version !== BACKUP_VERSION) return bad('Backup has an invalid version number.');
  if (!record(o.tables)) return bad('Backup has no tables.');
  if (o.settings != null && !record(o.settings)) return bad('Backup settings are invalid.');
  const settings = sanitizeSettings(o.settings);
  const tables = {} as BackupFile['tables'];
  const evidence = new Map<string, EvidenceRevision>();
  for (const name of TABLE_NAMES) {
    const rows = o.tables[name] === undefined && o.version === 1 ? [] : o.tables[name];
    if (!Array.isArray(rows)) return bad(`Backup table "${name}" is missing or not a list.`);
    const keys = new Set<string | number>();
    const clean: object[] = [];
    for (const [i, row] of rows.entries()) {
      const prefix = `${name} row ${i + 1}`;
      if (!record(row)) return bad(`${prefix} is not an object.`);
      const field = KEY_FIELD[name];
      const key = row[field];
      const keyOk = name === 'rituals' || name === 'guides' ? Number.isSafeInteger(key) : typeof key === 'string' && key.length > 0;
      if (!keyOk) return bad(`${prefix} has an invalid "${field}".`);
      if (!stamp(row.updatedAt)) return bad(`${prefix} has an invalid "updatedAt".`);
      if (keys.has(key as string | number)) return bad(`${prefix} duplicates its key.`);
      keys.add(key as string | number);
      if (name === 'evidence') {
        if (typeof row.filename !== 'string' || !stamp(row.createdAt) || !stamp(row.size) || typeof row.mime !== 'string'
            || typeof row.slotId !== 'string' || typeof row.taskId !== 'string' || !Number.isSafeInteger(row.dayN)) return bad(`${prefix} has invalid evidence metadata.`);
        try { validateFilename(row.filename); } catch { return bad(`${prefix} has an unsafe filename.`); }
        const { updatedAt, createdAt, filename, size } = row;
        evidence.set(key as string, { id: key as string, updatedAt, createdAt, filename, size });
      }
      clean.push(portableRow(name, row, settings));
    }
    tables[name] = clean;
  }

  const attachments: BackupAttachment[] = [];
  const chats: AiChat[] = [];
  if (o.version === BACKUP_VERSION) {
    if (!Array.isArray(o.attachments) || !Array.isArray(o.chats)) return bad('Backup is missing the attachment or chat list.');
    const attached = new Set<string>();
    for (const a of o.attachments) {
      if (!record(a) || typeof a.id !== 'string') return bad('Backup contains an invalid attachment.');
      const rev = evidence.get(a.id);
      if (!rev || !sameEvidenceRevision(rev, a as EvidenceRevision) || attached.has(a.id)) return bad('An attachment does not match a unique evidence revision.');
      if (!base64MatchesSize(a.base64, rev.size) || typeof a.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(a.sha256)) return bad('An evidence attachment is malformed.');
      attached.add(a.id);
      attachments.push({ ...rev, base64: a.base64, sha256: a.sha256 });
    }
    const chatIds = new Set<string>();
    for (const chat of o.chats) {
      if (!record(chat) || typeof chat.id !== 'string' || !chat.id || chatIds.has(chat.id) || typeof chat.title !== 'string'
          || !stamp(chat.createdAt) || !stamp(chat.updatedAt) || !Array.isArray(chat.messages) || chat.messages.length > 200
          || !chat.messages.every((m) => record(m) && typeof m.id === 'string' && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && stamp(m.ts))) {
        return bad('Backup contains an invalid Thiã chat.');
      }
      chatIds.add(chat.id);
      chats.push(backupChat(chat as unknown as AiChat));
    }
  }

  return { ok: true, backup: {
    app: BACKUP_APP, version: o.version, exportedAt: typeof o.exportedAt === 'string' ? o.exportedAt : '', tables,
    settings, settingsUpdatedAt: o.version === BACKUP_VERSION && stamp(o.settingsUpdatedAt) ? o.settingsUpdatedAt : null, attachments, chats,
  } };
}

/** Incoming replaces existing only if strictly newer. */
export function isNewer(existingUpdatedAt: number | undefined, incomingUpdatedAt: number): boolean {
  return existingUpdatedAt === undefined || incomingUpdatedAt > existingUpdatedAt;
}
