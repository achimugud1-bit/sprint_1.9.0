import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { db, enqueue } from './db';
import { localIso } from './compute';
import { saveAndShare, type SaveResult } from './nativeFile';
import { useStore } from '../store/useStore';
import { buildBackup, isNewer, parseBackup, KEY_FIELD, type TableName } from './backupFormat';

const LAST_BACKUP_KEY = 'lastBackupAt';

export async function lastBackupAt(): Promise<number | null> {
  const r = await db.kv.get(LAST_BACKUP_KEY);
  return typeof r?.value === 'number' ? r.value : null;
}

/** Write every table to one JSON file and hand it to the share sheet (phone) or download (browser). */
export async function exportBackup(): Promise<SaveResult> {
  const result = await saveAndShare(`sprint-command-backup-${localIso()}.json`, await backupJson(), 'application/json');
  if (result !== 'cancelled') await db.kv.put({ key: LAST_BACKUP_KEY, value: Date.now() });
  return result;
}

async function backupJson(): Promise<string> {
  const [taskCompletion, touches, money, rituals, evidence, guides, settings] = await Promise.all([
    db.taskCompletion.toArray(),
    db.touches.toArray(),
    db.money.toArray(),
    db.rituals.toArray(),
    db.evidence.toArray(),
    db.guides.toArray(),
    db.kv.get('settings'),
  ]);
  const backup = buildBackup(
    { taskCompletion, touches, money, rituals, evidence, guides },
    (settings?.value as object | undefined) ?? null,
  );
  return JSON.stringify(backup, null, 2);
}

const AUTO_DIR = 'SprintCommand';
const AUTO_KEEP = 7;
let autoRunning = false;

/**
 * Android app only: once a day, write a backup into Documents/SprintCommand and
 * keep the newest 7. Silent; the More screen shows when it last worked.
 */
export async function autoBackup(): Promise<void> {
  if (!Capacitor.isNativePlatform() || autoRunning) return;
  autoRunning = true;
  try {
    const today = localIso();
    if ((await db.kv.get('autoBackupDay'))?.value === today) return;
    // a fresh install has nothing worth saving, and must not replace a good file
    const rows = await Promise.all([db.taskCompletion, db.touches, db.money, db.rituals].map((t) => t.count()));
    if (rows.every((n) => n === 0)) return;
    await Filesystem.writeFile({
      path: `${AUTO_DIR}/sprint-auto-${today}.json`, data: await backupJson(),
      directory: Directory.Documents, encoding: Encoding.UTF8, recursive: true,
    });
    await db.kv.put({ key: 'autoBackupDay', value: today });
    await db.kv.put({ key: LAST_BACKUP_KEY, value: Date.now() });
    try {
      const { files } = await Filesystem.readdir({ path: AUTO_DIR, directory: Directory.Documents });
      const old = files.map((x) => x.name).filter((n) => /^sprint-auto-.*\.json$/.test(n)).sort().slice(0, -AUTO_KEEP);
      for (const name of old) await Filesystem.deleteFile({ path: `${AUTO_DIR}/${name}`, directory: Directory.Documents });
    } catch { /* tidying can wait */ }
  } catch { /* storage refused: the manual export and its reminder remain */ } finally {
    autoRunning = false;
  }
}

/** Export and tell the user what happened. Used by the Settings and Ritual screens. */
export async function backupNow(): Promise<void> {
  const toast = useStore.getState().toast;
  try {
    const r = await exportBackup();
    if (r === 'shared') toast('Backup ready. Save it to Drive or send it to yourself.');
    else if (r === 'downloaded') toast('Backup downloaded.');
  } catch (e) {
    toast(`Backup failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export type ImportResult =
  | { ok: true; imported: number; skipped: number }
  | { ok: false; error: string };

type Keyed = Record<string, unknown> & { updatedAt: number };

/**
 * Restore from a backup file. Non-destructive: a row from the file is written only
 * if it is newer than the row already on the phone (same last-write-wins rule as sync).
 * Settings from the file replace matching settings on the phone.
 */
export async function importBackup(text: string): Promise<ImportResult> {
  const parsed = parseBackup(text);
  if (!parsed.ok) return parsed;
  const { backup } = parsed;

  let imported = 0;
  let skipped = 0;

  const tables = {
    taskCompletion: db.taskCompletion,
    touches: db.touches,
    money: db.money,
    rituals: db.rituals,
    evidence: db.evidence,
    guides: db.guides,
  } as const;

  await db.transaction('rw', [db.taskCompletion, db.touches, db.money, db.rituals, db.evidence, db.guides, db.kv, db.outbox], async () => {
    for (const name of Object.keys(tables) as TableName[]) {
      const table = tables[name] as unknown as {
        get: (k: string | number) => Promise<Keyed | undefined>;
        put: (row: Keyed) => Promise<unknown>;
      };
      for (const row of backup.tables[name] as Keyed[]) {
        const key = row[KEY_FIELD[name]] as string | number;
        const existing = await table.get(key);
        if (!isNewer(existing?.updatedAt, row.updatedAt)) {
          skipped++;
          continue;
        }
        await table.put(row);
        await enqueue(name, 'upsert', String(key), row);
        imported++;
      }
    }
    if (backup.settings) {
      const current = await db.kv.get('settings');
      const merged = { ...((current?.value as object | undefined) ?? {}), ...backup.settings };
      const updatedAt = Date.now();
      await db.kv.put({ key: 'settings', value: merged });
      await db.kv.put({ key: 'syncSettingsAt', value: updatedAt });
      await enqueue('settings', 'upsert', 'me', { ...merged, updatedAt });
    }
  });

  await useStore.getState().hydrate();
  return { ok: true, imported, skipped };
}
