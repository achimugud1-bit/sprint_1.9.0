import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { db, enqueue, type EvidenceRow } from './db';
import { localIso } from './compute';
import { bytesToBase64, saveAndShare, type SaveResult } from './nativeFile';
import { useStore } from '../store/useStore';
import { emitAiChatsChanged, loadAiStore, MAX_CHATS, saveAiStore, sortChats, type AiChat } from './aiChat';
import { matchesEvidenceVersion } from './syncRecords';
import { evidenceFolderKey } from './fileQueue';
import STARTER_GUIDE from '../data/guideDay1.md?raw';
import {
  BACKUP_TOO_LARGE, buildBackup, exceedsBackupSize, isNewer, parseBackup, sameEvidenceRevision,
  KEY_FIELD, MAX_BACKUP_BYTES, TABLE_NAMES, type BackupFile,
} from './backupFormat';

const LAST_BACKUP_KEY = 'lastBackupAt';
const AUTO_BACKUP_ISSUE_KEY = 'autoBackupIssue';

export async function lastBackupAt(): Promise<number | null> {
  const r = await db.kv.get(LAST_BACKUP_KEY);
  return typeof r?.value === 'number' ? r.value : null;
}

export async function lastAutoBackupIssue(): Promise<string | null> {
  const r = await db.kv.get(AUTO_BACKUP_ISSUE_KEY);
  return typeof r?.value === 'string' ? r.value : null;
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
}

function isPlaceholder(chat: AiChat): boolean {
  return !chat.messages.length && !chat.pinned && chat.title === 'New chat';
}

async function backupJson(skipEmpty: boolean): Promise<{ text: string; missingFiles: number } | null> {
  // Read row metadata and blob revisions in the same IndexedDB snapshot, then
  // do slow byte conversion outside the transaction.
  const snapshot = await db.transaction('r', [db.taskCompletion, db.touches, db.money, db.rituals, db.evidence, db.guides, db.blobs, db.kv], async () => {
    const [taskCompletion, touches, money, rituals, evidence, guides, settings, settingsStamp] = await Promise.all([
      db.taskCompletion.toArray(), db.touches.toArray(), db.money.toArray(), db.rituals.toArray(), db.evidence.toArray(),
      db.guides.toArray(), db.kv.get('settings'), db.kv.get('syncSettingsAt'),
    ]);
    const blobs = await db.blobs.bulkGet(evidence.map((row) => row.id));
    return { tables: { taskCompletion, touches, money, rituals, evidence, guides }, settings, settingsStamp, blobs };
  });
  const chats = loadAiStore().chats.filter((chat) => !isPlaceholder(chat));
  const { tables, settings, settingsStamp, blobs } = snapshot;
  // The bundled guide exists even before the user saves anything. All user
  // guides count, including edits to day one; chats and evidence count on their own.
  if (skipEmpty && !chats.length && !settings && TABLE_NAMES.every((name) => name === 'guides'
    ? !tables.guides.some((guide) => guide.dayN !== 1 || guide.raw !== STARTER_GUIDE)
    : !tables[name].length)) return null;

  const settingsValue = (settings?.value as object | undefined) ?? null;
  const map = (settingsValue as { folderMap?: Record<string, string> } | null)?.folderMap ?? {};
  const backup = buildBackup({ ...tables, evidence: tables.evidence.map((row) => ({
    ...row, targetPath: `${evidenceFolderKey(row, map)}/${row.filename}`,
  })) }, settingsValue, new Date(), { attachments: [], chats, settingsUpdatedAt: typeof settingsStamp?.value === 'number' ? settingsStamp.value : null });
  let encodedSize = new Blob([JSON.stringify(backup)]).size;
  if (encodedSize > MAX_BACKUP_BYTES) throw new Error(BACKUP_TOO_LARGE);

  for (const [index, row] of tables.evidence.entries()) {
    const local = blobs[index];
    if (!matchesEvidenceVersion(row, local)) continue;
    const { id, updatedAt, createdAt, filename, size } = row;
    const record = { id, updatedAt, createdAt, filename, size, sha256: '0'.repeat(64), base64: '' };
    encodedSize += new Blob([JSON.stringify(record)]).size + 1 + 4 * Math.ceil(size / 3);
    if (encodedSize > MAX_BACKUP_BYTES) throw new Error(BACKUP_TOO_LARGE);
    const bytes = new Uint8Array(await local.data.arrayBuffer());
    const hash = await sha256(bytes);
    backup.attachments.push({ ...record, sha256: hash, base64: bytesToBase64(bytes) });
  }
  return { text: JSON.stringify(backup), missingFiles: tables.evidence.length - backup.attachments.length };
}

async function writeBackup(): Promise<{ result: SaveResult; missingFiles: number }> {
  const backup = (await backupJson(false))!;
  const result = await saveAndShare(`sprint-command-backup-${localIso()}.json`, backup.text, 'application/json');
  // Android share completion is not confirmation of a durable save. Only a
  // successful Documents write (auto backup) can confirm a device backup there.
  if (result === 'downloaded') await db.kv.put({ key: LAST_BACKUP_KEY, value: Date.now() });
  return { result, missingFiles: backup.missingFiles };
}

export async function exportBackup(): Promise<SaveResult> {
  return (await writeBackup()).result;
}

const AUTO_DIR = 'SprintCommand';
const AUTO_KEEP = 7;
let autoRunning = false;

/** Native only: write one new local Documents backup per day, with bounded retention. */
export async function autoBackup(): Promise<void> {
  if (!Capacitor.isNativePlatform() || autoRunning) return;
  autoRunning = true;
  try {
    const today = localIso();
    if ((await db.kv.get('autoBackupDay'))?.value === today) return;
    const backup = await backupJson(true);
    if (!backup) return;
    const timestamp = Date.now();
    await Filesystem.writeFile({
      path: `${AUTO_DIR}/sprint-auto-${today}-${timestamp}.json`, data: backup.text,
      directory: Directory.Documents, encoding: Encoding.UTF8, recursive: true,
    });
    await db.transaction('rw', db.kv, async () => {
      await db.kv.put({ key: 'autoBackupDay', value: today });
      await db.kv.put({ key: LAST_BACKUP_KEY, value: timestamp });
      await db.kv.delete(AUTO_BACKUP_ISSUE_KEY);
    });
    try {
      const { files } = await Filesystem.readdir({ path: AUTO_DIR, directory: Directory.Documents });
      const old = files.map((x) => x.name).filter((n) => /^sprint-auto-\d{4}-\d{2}-\d{2}(?:-\d+)?\.json$/.test(n)).sort().slice(0, -AUTO_KEEP);
      for (const name of old) await Filesystem.deleteFile({ path: `${AUTO_DIR}/${name}`, directory: Directory.Documents });
    } catch { /* tidying can wait */ }
  } catch (error) {
    const message = error instanceof Error && error.message === BACKUP_TOO_LARGE ? BACKUP_TOO_LARGE : 'Automatic backup could not be written to Documents. Try a manual export.';
    await db.kv.put({ key: AUTO_BACKUP_ISSUE_KEY, value: message }).catch(() => undefined);
  } finally {
    autoRunning = false;
  }
}

/** Export and tell the user what happened. Used by More and Ritual. */
export async function backupNow(): Promise<void> {
  const toast = useStore.getState().toast;
  try {
    const { result, missingFiles } = await writeBackup();
    const note = missingFiles ? ` ${missingFiles} evidence record(s) have metadata only; keep separate copies.` : '';
    if (result === 'shared') toast(`Backup handed to Android sharing. Check your destination to confirm it was saved.${note}`);
    else if (result === 'downloaded') toast(`Backup download started.${note}`);
    else toast('Backup sharing cancelled.');
  } catch (e) {
    toast(`Backup failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export type ImportResult =
  | { ok: true; imported: number; skipped: number; restoredFiles: number; missingFiles: number; chatsImported: number; chatsSkipped: number; warning?: string }
  | { ok: false; error: string };

type Keyed = Record<string, unknown> & { updatedAt: number };
const outboxKey = (name: string, key: string | number) => `${name}\n${key}`;
const SHARED_SETTINGS = ['clearance', 'clearanceDate', 'scenario', 'muted'];

/** Verify all attachment bytes before starting a database write. */
async function decodeAttachments(backup: BackupFile): Promise<Map<string, Blob>> {
  const files = new Map<string, Blob>();
  const evidence = new Map((backup.tables.evidence as EvidenceRow[]).map((row) => [row.id, row]));
  for (const attachment of backup.attachments) {
    const { id, size, base64 } = attachment;
    const decoded = atob(base64);
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = decoded.charCodeAt(i);
    if (decoded.length !== size || await sha256(bytes) !== attachment.sha256) throw new Error('An evidence attachment failed its integrity check. No data was imported.');
    files.set(id, new Blob([bytes], { type: evidence.get(id)?.mime }));
  }
  return files;
}

async function restoreSettings(backup: BackupFile): Promise<void> {
  if (!backup.settings) return;
  const stored = await db.kv.get('settings');
  const current = (stored?.value ?? {}) as Record<string, unknown>;
  const stamp = (await db.kv.get('syncSettingsAt'))?.value;
  const incomingAt = backup.settingsUpdatedAt;
  const newer = incomingAt !== null && typeof stamp === 'number' && incomingAt > stamp;
  const merged = { ...current };
  for (const [key, value] of Object.entries(backup.settings)) {
    // Local-only preferences have no tracked revision. Legacy backups don't
    // have one for shared preferences either: fill only previously unset keys.
    if (current[key] === undefined || (newer && SHARED_SETTINGS.includes(key))) merged[key] = value;
  }
  const sharedChanged = SHARED_SETTINGS.some((key) => current[key] !== merged[key]);
  if (Object.keys(merged).some((key) => current[key] !== merged[key])) await db.kv.put({ key: 'settings', value: merged });
  const emptySharedSettings = SHARED_SETTINGS.every((key) => current[key] === undefined);
  const acceptRevision = (newer || emptySharedSettings) && SHARED_SETTINGS.some((key) => backup.settings?.[key] !== undefined);
  const previousAt = typeof stamp === 'number' ? stamp : 0;
  const updatedAt = Math.max(previousAt, acceptRevision ? incomingAt ?? 0 : 0);
  if (sharedChanged || updatedAt > previousAt) {
    await db.kv.put({ key: 'syncSettingsAt', value: updatedAt });
    const sharedValues = Object.fromEntries(SHARED_SETTINGS.map((key) => [key, merged[key]]));
    await enqueue('settings', 'upsert', 'me', { ...sharedValues, updatedAt });
  }
}

function mergeChats(incoming: AiChat[], deleted: Map<string, number>): { chats: AiChat[]; warning?: string } {
  if (!incoming.length) return { chats: [] };
  const local = loadAiStore();
  const chats = new Map(local.chats.filter((chat) => !isPlaceholder(chat)).map((chat) => [chat.id, chat]));
  const restored: AiChat[] = [];
  for (const chat of [...incoming].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (chat.updatedAt <= (deleted.get(outboxKey('aiChats', chat.id)) ?? -1)) continue;
    const existing = chats.get(chat.id);
    if (!isNewer(existing?.updatedAt, chat.updatedAt) || (!existing && chats.size >= MAX_CHATS)) continue;
    chats.set(chat.id, chat);
    restored.push(chat);
  }
  if (!restored.length) return { chats: [] };
  const sorted = sortChats([...chats.values()]);
  if (!saveAiStore({ chats: sorted, activeId: chats.has(local.activeId) ? local.activeId : sorted[0].id })) {
    return { chats: [], warning: 'Thiã chats could not be saved to local storage. Your existing chats were kept.' };
  }
  emitAiChatsChanged();
  return { chats: restored };
}

/** Restore non-destructively. An equal evidence revision may regain a missing blob, not overwrite a good one. */
export async function importBackup(text: string): Promise<ImportResult> {
  const parsed = parseBackup(text);
  if (!parsed.ok) return parsed;
  const { backup } = parsed;
  let files: Map<string, Blob>;
  try { files = await decodeAttachments(backup); }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }

  let imported = 0;
  let skipped = 0;
  let restoredFiles = 0;
  let missingFiles = 0;
  const deleted = new Map<string, number>();
  const tables = {
    taskCompletion: db.taskCompletion, touches: db.touches, money: db.money,
    rituals: db.rituals, evidence: db.evidence, guides: db.guides,
  } as const;

  await db.transaction('rw', [...Object.values(tables), db.blobs, db.kv, db.outbox], async () => {
    for (const entry of await db.outbox.toArray()) {
      const key = outboxKey(entry.tbl, entry.rowId);
      if (entry.op === 'delete') deleted.set(key, entry.updatedAt);
      else deleted.delete(key);
    }
    for (const name of TABLE_NAMES) {
      const table = tables[name] as unknown as {
        get: (key: string | number) => Promise<Keyed | undefined>;
        put: (row: Keyed) => Promise<unknown>;
      };
      for (const row of backup.tables[name] as Keyed[]) {
        const key = row[KEY_FIELD[name]] as string | number;
        if (row.updatedAt <= (deleted.get(outboxKey(name, key)) ?? -1)) { skipped++; continue; }
        const existing = await table.get(key);
        const localAt = name === 'guides' && key === 1 && existing?.raw === STARTER_GUIDE ? 0 : existing?.updatedAt;
        const replace = isNewer(localAt, row.updatedAt);
        if (name === 'evidence') {
          const incoming = row as unknown as EvidenceRow;
          const current = existing as unknown as EvidenceRow | undefined;
          const attachment = files.get(incoming.id);
          const local = await db.blobs.get(incoming.id);
          const hasLocalBytes = !!current && matchesEvidenceVersion(current, local);
          // Don't trade a usable local attachment for metadata with no bytes.
          if (replace && (attachment || !current || (!hasLocalBytes && !current.storagePath))) {
            await table.put(row);
            imported++;
            if (attachment) {
              await db.blobs.put({ id: incoming.id, data: attachment, updatedAt: incoming.updatedAt });
              await enqueue(name, 'upsert', incoming.id, incoming);
              restoredFiles++;
            } else {
              // A blob with no matching metadata is not proof this imported
              // revision has a copy. Keep its bytes, but do not associate it.
              if (local?.updatedAt === incoming.updatedAt) await db.blobs.put({ ...local, updatedAt: undefined });
              missingFiles++;
            }
          } else {
            skipped++;
            if (current && sameEvidenceRevision(current, incoming) && !hasLocalBytes) {
              if (attachment) {
                await db.blobs.put({ id: current.id, data: attachment, updatedAt: current.updatedAt });
                if (!current.storagePath) await enqueue(name, 'upsert', current.id, current);
                restoredFiles++;
              } else {
                missingFiles++;
              }
            }
          }
          continue;
        }
        if (!replace || (name === 'guides' && key === 1 && existing && row.raw === STARTER_GUIDE)) { skipped++; continue; }
        await table.put(row);
        await enqueue(name, 'upsert', String(key), row);
        imported++;
      }
    }
    await restoreSettings(backup);
  });

  const { chats, warning: chatStorageWarning } = mergeChats(backup.chats, deleted);
  let warning = chatStorageWarning;
  if (chats.length) {
    try {
      await db.transaction('rw', db.outbox, async () => {
        const current = new Map(loadAiStore().chats.map((chat) => [chat.id, chat.updatedAt]));
        for (const chat of chats) if (current.get(chat.id) === chat.updatedAt) await enqueue('aiChats', 'upsert', chat.id, chat);
      });
    } catch {
      warning = 'Thiã chats were restored locally but could not be queued for sync.';
    }
  }
  await useStore.getState().hydrate();
  return { ok: true, imported, skipped, restoredFiles, missingFiles, chatsImported: chats.length, chatsSkipped: backup.chats.length - chats.length, warning };
}
