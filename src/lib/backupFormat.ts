/**
 * Backup file format (JSON). Pure functions only, no imports, so this file can
 * be unit-tested in plain Node. Database access lives in backup.ts.
 *
 * What is in a backup: task ticks, outreach touches, money jobs, Sunday rituals,
 * evidence METADATA (names and paths) and your settings.
 * What is NOT in a backup: the evidence files themselves, the Supabase keys and
 * the sync queue.
 */

export const BACKUP_APP = 'sprint-command';
export const BACKUP_VERSION = 1;

export const TABLE_NAMES = ['taskCompletion', 'touches', 'money', 'rituals', 'evidence', 'guides'] as const;
export type TableName = (typeof TABLE_NAMES)[number];

/** Which field identifies a row in each table. */
export const KEY_FIELD: Record<TableName, string> = {
  taskCompletion: 'taskId',
  touches: 'id',
  money: 'id',
  rituals: 'week',
  evidence: 'id',
  guides: 'dayN',
};

export interface BackupFile {
  app: typeof BACKUP_APP;
  version: number;
  exportedAt: string; // ISO timestamp
  tables: Record<TableName, object[]>;
  settings: object | null;
}

export function buildBackup(
  tables: Record<TableName, readonly object[]>,
  settings: object | null,
  now: Date = new Date(),
): BackupFile {
  return {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    tables: {
      taskCompletion: [...tables.taskCompletion],
      touches: [...tables.touches],
      money: [...tables.money],
      rituals: [...tables.rituals],
      evidence: [...tables.evidence],
      guides: [...tables.guides],
    },
    settings,
  };
}

export type ParseResult = { ok: true; backup: BackupFile } | { ok: false; error: string };

export function parseBackup(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'This file is not valid JSON.' };
  }
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'This is not a Sprint Command backup.' };
  const o = raw as Record<string, unknown>;
  if (o.app !== BACKUP_APP) return { ok: false, error: 'This is not a Sprint Command backup.' };
  if (typeof o.version !== 'number') return { ok: false, error: 'Backup has no version number.' };
  if (o.version > BACKUP_VERSION) {
    return { ok: false, error: 'This backup was made by a newer version of the app. Update the app first.' };
  }
  if (typeof o.tables !== 'object' || o.tables === null) return { ok: false, error: 'Backup has no tables.' };
  const t = o.tables as Record<string, unknown>;

  const out = {} as Record<TableName, object[]>;
  for (const name of TABLE_NAMES) {
    const rows = t[name];
    if (rows === undefined) {
      out[name] = [];
      continue;
    }
    if (!Array.isArray(rows)) return { ok: false, error: `Backup table "${name}" is not a list.` };
    const keyField = KEY_FIELD[name];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (typeof r !== 'object' || r === null) return { ok: false, error: `${name} row ${i + 1} is not an object.` };
      const rec = r as Record<string, unknown>;
      const key = rec[keyField];
      const keyOk = name === 'rituals' || name === 'guides'
        ? typeof key === 'number' && Number.isFinite(key)
        : typeof key === 'string' && key.length > 0;
      if (!keyOk) return { ok: false, error: `${name} row ${i + 1} is missing "${keyField}".` };
      if (typeof rec.updatedAt !== 'number' || !Number.isFinite(rec.updatedAt)) {
        return { ok: false, error: `${name} row ${i + 1} is missing "updatedAt".` };
      }
    }
    out[name] = rows as object[];
  }

  let settings: object | null = null;
  if (o.settings !== undefined && o.settings !== null) {
    if (typeof o.settings !== 'object' || Array.isArray(o.settings)) return { ok: false, error: 'Backup settings are invalid.' };
    settings = o.settings as object;
  }

  return {
    ok: true,
    backup: {
      app: BACKUP_APP,
      version: o.version,
      exportedAt: typeof o.exportedAt === 'string' ? o.exportedAt : '',
      tables: out,
      settings,
    },
  };
}

/** Last-write-wins, same rule the sync uses: incoming replaces existing only if strictly newer. */
export function isNewer(existingUpdatedAt: number | undefined, incomingUpdatedAt: number): boolean {
  return existingUpdatedAt === undefined || incomingUpdatedAt > existingUpdatedAt;
}
