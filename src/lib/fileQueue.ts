import { Capacitor } from '@capacitor/core';
import { db, enqueue, newId, type EvidenceRow } from './db';
import { currentUserId, getSupabase, isConfigured } from './supabase';
import { extFor, targetPathFor, writeToFolder } from './folder';

/** Evidence pipeline: laptop writes folder directly; phone queues to Storage. */

export function isNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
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

export async function saveEvidence(ctx: FileContext, file: Blob, filename?: string): Promise<EvidenceRow> {
  const id = ctx.slotId;
  const fname = filename || `${ctx.date}_d${String(ctx.dayN).padStart(2, '0')}_${ctx.slug}.${extFor(ctx.accept)}`;
  const path = targetPathFor(ctx.date, ctx.dayN, ctx.folder, ctx.slug, ctx.accept, ctx.folderMap, ctx.rootName);
  const now = Date.now();

  const row: EvidenceRow = {
    id, dayN: ctx.dayN, taskId: ctx.taskId, slotId: ctx.slotId, filename: fname,
    targetPath: path, storagePath: null, size: file.size, mime: file.type || 'application/octet-stream',
    mode: 'download', filed: false, createdAt: now, updatedAt: now,
  };

  const native = isNative();
  const sb = getSupabase();
  const uid = await currentUserId();

  if (!native && (await writeToFolder(path, file)).ok) {
    row.mode = 'folder';
    row.filed = true;
  } else if (sb && uid) {
    const storagePath = `${uid}/${ctx.dayN}/${ctx.slotId}/${fname}`;
    const { error } = await sb.storage.from('evidence').upload(storagePath, file, { upsert: true });
    if (!error) {
      row.mode = 'queue';
      row.storagePath = storagePath;
    } else {
      await db.blobs.put({ id, data: file });
      row.mode = 'queue';
    }
  } else {
    // offline / unconfigured: keep the blob locally, queue for later
    await db.blobs.put({ id, data: file });
    row.mode = 'queue';
  }

  await db.evidence.put(row);
  await enqueue('evidence', 'upsert', row.id, row);
  return row;
}

/** Phone: pick a file via a plain input (works in the Android WebView). */
export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

/** Laptop online: file pending phone uploads into the linked folder. */
export async function filePendingUploads(
  folderMap: Record<string, string>, rootName: string,
): Promise<{ filed: number; paths: string[] }> {
  const sb = getSupabase();
  const uid = await currentUserId();
  const pending = await db.evidence.where('filed').equals(0).toArray();
  const rows = pending.filter((r) => r.mode === 'queue');
  let filed = 0;
  const paths: string[] = [];

  for (const r of rows) {
    let blob: Blob | null = null;
    if (r.storagePath && sb) {
      const { data } = await sb.storage.from('evidence').download(r.storagePath);
      blob = data;
    }
    if (!blob) {
      const local = await db.blobs.get(r.id);
      blob = local?.data ?? null;
    }
    if (!blob) continue;

    const path = r.targetPath || targetPathFor(
      `${r.dayN}`, r.dayN, '02-proof', r.slotId, '.png', folderMap, rootName,
    );
    const res = await writeToFolder(path, blob);
    if (res.ok) {
      const updated: EvidenceRow = { ...r, mode: 'folder', filed: true, targetPath: path, updatedAt: Date.now() };
      await db.evidence.put(updated);
      await enqueue('evidence', 'upsert', updated.id, updated);
      if (sb) await sb.from('evidence').upsert({ ...toSupabaseRow(updated), user_id: uid });
      filed++;
      paths.push(path);
    }
  }
  return { filed, paths };
}

export function toSupabaseRow(r: EvidenceRow) {
  return {
    id: r.id, day_n: r.dayN, task_id: r.taskId, slot_id: r.slotId, filename: r.filename,
    target_path: r.targetPath, storage_path: r.storagePath, size: r.size, mime: r.mime,
    mode: r.mode, filed: r.filed, created_at: new Date(r.createdAt).toISOString(),
    updated_at: new Date(r.updatedAt).toISOString(),
  };
}

export { newId };
