import { Capacitor } from '@capacitor/core';
import { DAYS } from '../data/days';
import { db, enqueue, type EvidenceRow } from './db';
import { assertCloudSyncContextCurrent, getCloudSyncContext, type CloudSyncContext } from './supabase';
import { announceFolderChange, folderStatus, verifyFolderFiles, writeToFolder, type FolderStatus } from './folder';
import { saveAndShare, type SaveResult } from './nativeFile';
import { matchesEvidenceVersion } from './syncRecords';
import { evidenceFilename, isFolderKey, resolveFolderMap, validateFilename } from './folderPaths';

const plannedFolders = new Map(DAYS.flatMap((day) => day.tasks.flatMap((task) =>
  (task.evidence ?? []).map((slot) => [slot.id, slot.folder] as const))));

export function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

export interface FileContext {
  dayN: number;
  date: string;
  taskId: string;
  slotId: string;
  folder: string;
  slug: string;
  accept: string;
  folderMap: Record<string, string>;
  rootName: string;
}

type EvidenceVersion = Pick<EvidenceRow, 'id' | 'createdAt' | 'updatedAt' | 'filename' | 'size'>;

function sameVersion(a: EvidenceVersion | undefined, b: EvidenceVersion): boolean {
  return Boolean(a && a.id === b.id && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt
    && a.filename === b.filename && a.size === b.size);
}

function markerKey(destinationId: string, id: string): string {
  return `evidenceFiled:${destinationId}:${id}`;
}

type FilingMarker = EvidenceVersion & { path: string; digest?: string };

async function filingChecks(rows: EvidenceRow[], destinationId: string | null) {
  if (!destinationId || !rows.length) return { paths: {} as Record<string, string>, marked: new Set<string>() };
  const markers = await db.kv.bulkGet(rows.map((row) => markerKey(destinationId, row.id)));
  const matches = rows.flatMap((row, i) => {
    const marker = markers[i]?.value as FilingMarker | undefined;
    return marker && typeof marker.path === 'string' && marker.path.endsWith(`/${row.filename}`) && sameVersion(marker, row)
      ? [{ row, marker }] : [];
  });
  const checks = await Promise.all(matches.map(async ({ row, marker }) => {
    const digest = typeof marker.digest === 'string' && /^[0-9a-f]{64}$/.test(marker.digest) ? marker.digest : undefined;
    const local = digest ? undefined : await db.blobs.get(row.id);
    return { path: marker.path, size: row.size, digest, local: matchesEvidenceVersion(row, local) ? local.data : undefined };
  }));
  const verified = await verifyFolderFiles(destinationId, checks);
  return {
    paths: Object.fromEntries(matches.flatMap(({ row, marker }, i) => verified[i] ? [[row.id, marker.path]] : [])),
    marked: new Set(matches.map(({ row }) => row.id)),
  };
}

export async function filedPathsFor(rows: EvidenceRow[], destinationId: string | null): Promise<Record<string, string>> {
  return (await filingChecks(rows, destinationId)).paths;
}

/** Metadata can exist without a retained attachment, e.g. after a legacy restore. */
export async function localEvidenceIds(rows: EvidenceRow[]): Promise<Set<string>> {
  const blobs = await db.blobs.bulkGet(rows.map((row) => row.id));
  return new Set(rows.flatMap((row, i) => matchesEvidenceVersion(row, blobs[i]) ? [row.id] : []));
}

/** Old clients reported a filed path including a root, not just a planned path. */
export function wasHistoricallyFiled(row: EvidenceRow): boolean {
  if (!row.filed) return false;
  const [key, filename, ...extra] = typeof row.targetPath === 'string' ? row.targetPath.split('/') : [];
  return !isFolderKey(key ?? '') || filename !== row.filename || extra.length > 0;
}

export function evidenceFolderKey(row: EvidenceRow, folderMap: Record<string, string>): string {
  const planned = plannedFolders.get(row.slotId) ?? plannedFolders.get(row.id);
  if (planned) return planned;
  // Old paths included a root and could contain a previous mapping. Never use
  // them as disk paths; recover a known category at most, preserving filename.
  const parts = typeof row.targetPath === 'string' ? row.targetPath.split('/') : [];
  const folder = parts.length === 2 ? parts[0] : parts.length === 3 ? parts[1] : '';
  if (isFolderKey(folder)) return folder;
  return Object.keys(folderMap ?? {}).find((name) => isFolderKey(name) && folderMap[name] === folder) ?? '02-proof';
}

async function fileBlob(
  row: EvidenceRow, blob: Blob, destinationId: string, folderMap: Record<string, string>, context?: CloudSyncContext,
): Promise<string> {
  const filename = validateFilename(row.filename);
  const path = `${folderMap[evidenceFolderKey(row, folderMap)]}/${filename}`;
  const assertCurrent = async () => {
    const current = await db.evidence.get(row.id);
    if (context) assertCloudSyncContextCurrent(context);
    if (!sameVersion(current, row) || (context && current?.storagePath !== row.storagePath)) {
      throw new Error('The evidence changed while it was being filed. Try again.');
    }
  };
  const result = await writeToFolder(destinationId, path, blob, assertCurrent);
  if (!result.ok) throw new Error(result.error);
  await db.transaction('rw', db.kv, db.evidence, async () => {
    await assertCurrent();
    const { id, createdAt, updatedAt, filename, size } = row;
    await db.kv.put({ key: markerKey(destinationId, id), value: { id, createdAt, updatedAt, filename, size, path: result.path, digest: result.digest } });
    if (context) assertCloudSyncContextCurrent(context);
  });
  return result.path;
}

/** The attachment, metadata and outbox write succeed or fail together. Only the
 * manual replacement UI supplies a revision explicitly approved by the user. */
export async function saveEvidence(
  ctx: FileContext, file: Blob, filename?: string, options: { replace?: EvidenceVersion } = {},
): Promise<EvidenceRow & { filingError?: string }> {
  const fname = evidenceFilename(ctx.date, ctx.dayN, ctx.slug, file, filename);
  const key = plannedFolders.get(ctx.slotId) ?? (isFolderKey(ctx.folder) ? ctx.folder : '02-proof');
  const row = await db.transaction('rw', db.evidence, db.blobs, db.outbox, async () => {
    const previous = await db.evidence.get(ctx.slotId) ?? await db.evidence.filter((e) => e.slotId === ctx.slotId).first();
    if (options.replace) {
      if (!sameVersion(previous, options.replace)) throw new Error('The evidence slot changed after you selected it. Review it before trying again.');
    } else if (previous) {
      throw new Error('This evidence slot is occupied. Use Replace on the task to confirm an intentional replacement.');
    }
    const now = Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1);
    const row: EvidenceRow = {
      id: previous?.id ?? ctx.slotId, dayN: ctx.dayN, taskId: ctx.taskId, slotId: ctx.slotId, filename: fname,
      targetPath: `${key}/${fname}`, storagePath: null, size: file.size, mime: file.type || 'application/octet-stream',
      mode: 'queue', filed: false, createdAt: now, updatedAt: now,
    };
    await db.blobs.put({ id: row.id, data: file, updatedAt: now });
    await db.evidence.put(row);
    await enqueue('evidence', 'upsert', row.id, row);
    return row;
  });

  try {
    if (isNative()) return row;
    const status = await folderStatus();
    if (status.permission === 'granted' && status.destinationId) {
      const path = await fileBlob(row, file, status.destinationId, resolveFolderMap(ctx.folderMap));
      announceFolderChange();
      // Immediate callers can report the successful folder write; synced rows
      // remain portable and do not imply that another device filed this copy.
      return { ...row, targetPath: path, mode: 'folder', filed: true };
    }
  } catch (err) {
    return { ...row, filingError: err instanceof Error ? err.message : String(err) };
  }
  return row;
}

/** Pick a file via a plain input (also works in the Android WebView). */
export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

async function readBlob(row: EvidenceRow, getContext: () => Promise<CloudSyncContext | null>) {
  const local = await db.blobs.get(row.id);
  if (matchesEvidenceVersion(row, local)) return { blob: local.data };
  if (!row.storagePath) return { waiting: 'No local copy or cloud upload yet.' };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { waiting: 'Go online to retrieve the cloud copy.' };
  const context = await getContext();
  if (!context) return { waiting: 'Sign in to cloud sync to retrieve this file.' };
  const parts = row.storagePath.split('/');
  if (parts.length < 2 || parts[0] !== context.uid || parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))) {
    throw new Error('The cloud file path is not valid for this account.');
  }
  assertCloudSyncContextCurrent(context);
  const { data, error } = await context.client.storage.from('evidence').download(row.storagePath);
  assertCloudSyncContextCurrent(context);
  if (error || !data) throw new Error('Could not retrieve the cloud file. Check sync and try again.');
  if (data.size !== row.size) throw new Error('The cloud file does not match the saved evidence size.');
  return { blob: data, context };
}

/** Explicit fallback; downloading a copy never sets a filing marker. */
export async function downloadEvidence(row: EvidenceRow): Promise<SaveResult> {
  const filename = validateFilename(row.filename);
  const { blob, waiting, context } = await readBlob(row, getCloudSyncContext);
  if (!blob) throw new Error(waiting);
  const assertCurrent = async () => {
    const current = await db.evidence.get(row.id);
    if (!sameVersion(current, row) || (context && current?.storagePath !== row.storagePath)) throw new Error('The evidence changed. Try again.');
    if (context) assertCloudSyncContextCurrent(context);
  };
  await assertCurrent();
  return saveAndShare(filename, blob, blob.type || row.mime, assertCurrent);
}

export interface FilingResult {
  status: FolderStatus['permission'];
  filed: number;
  paths: string[];
  awaitingUpload: number;
  skippedHistorical: number;
  errors: { id: string; filename: string; message: string }[];
}

let batch: Promise<unknown> = Promise.resolve();
let lastReport: { destinationId: string; result: FilingResult } | undefined;

export function lastFilingResult(destinationId: string | null): FilingResult | null {
  return lastReport && lastReport.destinationId === destinationId ? lastReport.result : null;
}

export function filePendingUploads(
  folderMap: Record<string, string>, options: { includeHistorical?: boolean; automatic?: boolean } = {},
): Promise<FilingResult> {
  const run = batch.then(async () => {
    const status = await folderStatus();
    const result: FilingResult = { status: status.permission, filed: 0, paths: [], awaitingUpload: 0, skippedHistorical: 0, errors: [] };
    const destinationId = status.destinationId;
    if (isNative() || status.permission !== 'granted' || !destinationId || (options.automatic && !status.autoFile)) return result;
    const names = resolveFolderMap(folderMap);
    const rows = await db.evidence.toArray();
    const { paths, marked } = await filingChecks(rows, destinationId);
    let cloud: Promise<CloudSyncContext | null> | undefined;
    for (const row of rows) {
      if (Object.prototype.hasOwnProperty.call(paths, row.id)) continue;
      // A marker for this destination/revision may have gone stale. Retry it
      // even when older cloud metadata describes it as historically filed.
      if (wasHistoricallyFiled(row) && !marked.has(row.id) && !options.includeHistorical) { result.skippedHistorical++; continue; }
      try {
        const { blob, context } = await readBlob(row, () => cloud ??= getCloudSyncContext());
        if (!blob) { result.awaitingUpload++; continue; }
        const path = await fileBlob(row, blob, destinationId, names, context);
        result.filed++;
        result.paths.push(path);
      } catch (err) {
        result.errors.push({ id: row.id, filename: row.filename, message: err instanceof Error ? err.message : String(err) });
      }
    }
    lastReport = { destinationId, result };
    announceFolderChange();
    return result;
  });
  batch = run.catch(() => undefined);
  return run;
}

/** Run after cloud pull only for a destination the user previously enabled. */
export async function autoFilePendingUploads(folderMap: Record<string, string>): Promise<FilingResult | null> {
  if (isNative()) return null;
  const status = await folderStatus();
  return status.permission === 'granted' && status.autoFile
    ? filePendingUploads(folderMap, { automatic: true }) : null;
}
