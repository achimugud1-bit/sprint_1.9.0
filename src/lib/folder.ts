import { db } from './db';
import { downloadText } from './csv';

/** File System Access API — laptop evidence filing (Section 6.3/6.4). */

const HANDLE_KEY = 'folderHandle';
const ROOT_KEY = 'folderRoot'; // last confirmed root name

export function folderSupported(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

async function getHandle(): Promise<FileSystemDirectoryHandle | null> {
  const row = await db.kv.get(HANDLE_KEY);
  return (row?.value as FileSystemDirectoryHandle) ?? null;
}

export async function linkFolder(): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w = window as any;
  const handle: FileSystemDirectoryHandle = await w.showDirectoryPicker({ mode: 'readwrite' });
  await db.kv.put({ key: HANDLE_KEY, value: handle });
  await db.kv.put({ key: ROOT_KEY, value: handle.name });
  return handle.name;
}

export async function unlinkFolder(): Promise<void> {
  await db.kv.delete(HANDLE_KEY);
  await db.kv.delete(ROOT_KEY);
}

export type PermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported';

export async function folderPermission(): Promise<PermissionState> {
  const handle = await getHandle();
  if (!handle) return 'unsupported';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q = await (handle as any).queryPermission({ mode: 'readwrite' });
  return q as PermissionState;
}

/** Must be called from a user gesture when state === 'prompt'. */
export async function requestFolderPermission(): Promise<boolean> {
  const handle = await getHandle();
  if (!handle) return false;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = await (handle as any).requestPermission({ mode: 'readwrite' });
  return r === 'granted';
}

export async function linkedRootName(): Promise<string | null> {
  const row = await db.kv.get(ROOT_KEY);
  return (row?.value as string) ?? null;
}

export function extFor(accept: string): string {
  if (accept.includes('csv')) return 'csv';
  if (accept.includes('video')) return 'mp4';
  const m = /^\.(png|jpe?g|webp|gif|pdf|txt|md|docx?|xlsx?|zip|json|mp4|mov)$/i.exec(accept.trim());
  if (m) return m[1].toLowerCase().replace('jpeg', 'jpg');
  return 'png';
}

/** Full relative path per Section 6.2: sprint/<folder>/<date>_dNN_slug.ext */
export function targetPathFor(
  date: string, n: number, folder: string, slug: string, accept: string,
  folderMap: Record<string, string>, rootName: string,
): string {
  const fname = `${date}_d${String(n).padStart(2, '0')}_${slug}.${extFor(accept)}`;
  const dir = folderMap[folder] ?? folder;
  return `${rootName}/${dir}/${fname}`;
}

/** Write a blob into the linked folder; returns the full relative path. */
export async function writeToFolder(
  relPath: string, blob: Blob,
): Promise<{ ok: boolean; path: string; error?: string }> {
  const handle = await getHandle();
  if (!handle) return { ok: false, path: relPath, error: 'no-folder' };
  try {
    const parts = relPath.split('/').filter(Boolean);
    const filename = parts.pop()!;
    let dir = handle;
    for (const p of parts) {
      dir = await dir.getDirectoryHandle(p, { create: true });
    }
    const fh = await dir.getFileHandle(filename, { create: true });
    const writable = await fh.createWritable();
    await writable.write(blob);
    await writable.close();
    return { ok: true, path: relPath };
  } catch (e) {
    return { ok: false, path: relPath, error: String(e) };
  }
}

/** Firefox / no-API fallback: download with the correct filename. */
export function downloadInstead(blob: Blob, relPath: string): void {
  const filename = relPath.split('/').pop() || 'evidence.png';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export { downloadText };
