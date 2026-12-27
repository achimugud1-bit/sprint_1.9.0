import { db } from './db';
import { parseTargetPath, resolveFolderMap } from './folderPaths';

/** File System Access API: both the handle and the destination IDs are device-local. */
const HANDLE_KEY = 'folderHandle';
const OLD_ROOT_KEY = 'folderRoot';
const DESTINATIONS_KEY = 'folderDestinations';
export const FOLDER_CHANGED = 'sprint:folder-changed';
const WRITE_ACCESS = { mode: 'readwrite' } as const;

type DirectoryHandle = FileSystemDirectoryHandle & {
  queryPermission?: (options: typeof WRITE_ACCESS) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (options: typeof WRITE_ACCESS) => Promise<'granted' | 'denied' | 'prompt'>;
};
type DirectoryPicker = (options: typeof WRITE_ACCESS) => Promise<DirectoryHandle>;
interface Destination { id: string; handle: DirectoryHandle }
export type PermissionState = 'granted' | 'denied' | 'prompt' | 'unlinked' | 'unsupported' | 'unavailable';
export interface FolderStatus { permission: PermissionState; name: string | null; destinationId: string | null; autoFile: boolean }

const picker = () => typeof window === 'undefined' ? undefined : (window as Window & { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
export const folderSupported = (): boolean => typeof picker() === 'function';
export const announceFolderChange = (): void => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(FOLDER_CHANGED));
};

function isDirectory(value: unknown): value is DirectoryHandle {
  const h = value as DirectoryHandle | null;
  return h?.kind === 'directory' && typeof h.getDirectoryHandle === 'function';
}

async function getDestination(): Promise<Destination | null> {
  const saved = (await db.kv.get(HANDLE_KEY))?.value;
  if (isDirectory(saved)) return { id: 'legacy-folder', handle: saved };
  const destination = saved as Destination | undefined;
  return destination && typeof destination.id === 'string' && isDirectory(destination.handle) ? destination : null;
}

async function queryPermission(handle: DirectoryHandle): Promise<PermissionState> {
  try { return await handle.queryPermission?.(WRITE_ACCESS) ?? 'unavailable'; }
  catch { return 'unavailable'; }
}

export async function folderStatus(): Promise<FolderStatus> {
  try {
    const destination = await getDestination();
    if (destination) {
      const [permission, auto] = await Promise.all([
        queryPermission(destination.handle), db.kv.get(`folderAutoFile:${destination.id}`),
      ]);
      return { permission, name: destination.handle.name, destinationId: destination.id, autoFile: auto?.value === true };
    }
    return { permission: folderSupported() ? 'unlinked' : 'unsupported', name: null, destinationId: null, autoFile: false };
  } catch {
    return { permission: 'unavailable', name: null, destinationId: null, autoFile: false };
  }
}

export async function folderPermission(): Promise<PermissionState> {
  return (await folderStatus()).permission;
}

export async function setAutoFiling(enabled: boolean): Promise<void> {
  await withFolderLock(async () => {
    const destination = await getDestination();
    if (!destination) throw new Error('Link a folder on this device first.');
    await db.kv.put({ key: `folderAutoFile:${destination.id}`, value: enabled });
  });
  announceFolderChange();
}

let localLock: Promise<unknown> = Promise.resolve();
async function withFolderLock<T>(fn: () => Promise<T>): Promise<T> {
  // The browser lock serializes directory operations across tabs. The fallback at
  // least serializes work from multiple app actions in the same tab.
  if (typeof navigator !== 'undefined' && navigator.locks) return navigator.locks.request('sprint-command:evidence-folder', fn);
  const next = localLock.then(fn);
  localLock = next.catch(() => undefined);
  return next;
}

export async function linkFolder(folderMap: Record<string, string>): Promise<string> {
  const names = resolveFolderMap(folderMap);
  const show = picker();
  if (!show) throw new Error('This browser cannot link a folder. Use Download instead.');
  const handle = await show.call(window, WRITE_ACCESS);
  if (!isDirectory(handle) || await queryPermission(handle) !== 'granted') {
    throw new Error('The browser did not grant write access to that folder.');
  }
  await withFolderLock(async () => {
    const old = await getDestination();
    const stored = (await db.kv.get(DESTINATIONS_KEY))?.value as Destination[] | undefined;
    const destinations = Array.isArray(stored) ? stored : [];
    if (old && !destinations.some((d) => d.id === old.id)) destinations.push(old);
    let matched: Destination | undefined;
    for (const candidate of destinations) {
      try {
        if (await handle.isSameEntry(candidate.handle)) { matched = candidate; break; }
      } catch { /* A previously used directory may no longer exist. */ }
    }
    // Publish the link only after all six directories have been verified/created.
    for (const name of Object.values(names)) await handle.getDirectoryHandle(name, { create: true });
    const next: Destination = { id: matched?.id ?? crypto.randomUUID(), handle };
    await db.transaction('rw', db.kv, async () => {
      await db.kv.put({ key: HANDLE_KEY, value: next });
      await db.kv.put({ key: DESTINATIONS_KEY, value: [...destinations.filter((d) => d.id !== next.id), next] });
      await db.kv.delete(OLD_ROOT_KEY);
    });
  });
  announceFolderChange();
  return handle.name;
}

export async function unlinkFolder(): Promise<void> {
  await withFolderLock(() => db.transaction('rw', db.kv, async () => {
    const active = await getDestination();
    if (active) {
      const stored = (await db.kv.get(DESTINATIONS_KEY))?.value as Destination[] | undefined;
      const destinations = Array.isArray(stored) ? stored : [];
      if (!destinations.some((d) => d.id === active.id)) {
        await db.kv.put({ key: DESTINATIONS_KEY, value: [...destinations, active] });
      }
      await db.kv.delete(`folderAutoFile:${active.id}`);
    }
    // Historic handles are only compared with a later, newly picked directory
    // to recover its filing identity; only the active handle can file evidence.
    await db.kv.delete(HANDLE_KEY);
    await db.kv.delete(OLD_ROOT_KEY);
  }));
  announceFolderChange();
}

/** Call from a user gesture. Background filing never requests permission. */
export async function requestFolderPermission(): Promise<boolean> {
  let granted = false;
  try {
    const destination = await getDestination();
    if (destination) granted = await destination.handle.requestPermission?.(WRITE_ACCESS) === 'granted';
  } catch { /* The user can relink if the browser no longer recognizes the handle. */ }
  announceFolderChange();
  return granted;
}

function errorName(error: unknown): string | undefined {
  return (error as { name?: string } | null)?.name;
}

async function equalBytes(a: Blob, b: Blob): Promise<boolean> {
  if (a.size !== b.size) return false;
  // Keep memory bounded for videos and other large evidence files.
  const block = 1024 * 1024;
  for (let i = 0; i < a.size; i += block) {
    const [left, right] = await Promise.all([a.slice(i, i + block).arrayBuffer(), b.slice(i, i + block).arrayBuffer()]);
    const x = new Uint8Array(left), y = new Uint8Array(right);
    for (let j = 0; j < x.length; j++) if (x[j] !== y[j]) return false;
  }
  return true;
}

// Each block is hashed separately so verifying a large video does not require
// reading it all into memory. The marker stores only the final digest.
async function fingerprint(blob: Blob): Promise<string> {
  const block = 1024 * 1024;
  const digests = new Uint8Array(Math.ceil(blob.size / block) * 32);
  for (let i = 0; i < blob.size; i += block) {
    const bytes = await blob.slice(i, i + block).arrayBuffer();
    digests.set(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), i / block * 32);
  }
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', digests)), (b) => b.toString(16).padStart(2, '0')).join('');
}

interface FolderCheck { path: string; size: number; digest?: string; local?: Blob }

/** Check the active destination using only existing handles. Never create entries or prompt. */
export async function verifyFolderFiles(destinationId: string, checks: FolderCheck[]): Promise<boolean[]> {
  if (!checks.length) return [];
  return withFolderLock(async () => {
    const destination = await getDestination();
    if (!destination || destination.id !== destinationId || await queryPermission(destination.handle) !== 'granted') return checks.map(() => false);
    const verified: boolean[] = [];
    for (const check of checks) {
      try {
        const { directory, filename } = parseTargetPath(check.path);
        const dir = await destination.handle.getDirectoryHandle(directory, { create: false });
        const handle = await dir.getFileHandle(filename, { create: false });
        const file = await handle.getFile();
        verified.push(file.size === check.size && (check.digest !== undefined
          ? await fingerprint(file) === check.digest
          : !!check.local && await equalBytes(file, check.local)));
      } catch { verified.push(false); }
    }
    return verified;
  });
}

export type FolderWriteResult = { ok: true; path: string; digest: string } | { ok: false; path: string; error: string };

/** Never intentionally open an occupied path for writing. An identical file already counts as filed. */
export async function writeToFolder(
  destinationId: string, relPath: string, blob: Blob, assertCurrent?: () => Promise<void>,
): Promise<FolderWriteResult> {
  return withFolderLock(async () => {
    const bad = (error: string): FolderWriteResult => ({ ok: false, path: relPath, error });
    const conflict = () => bad('A different file already uses this name. Nothing was overwritten.');
    const verified = async (): Promise<FolderWriteResult> => {
      const digest = await fingerprint(blob);
      await assertCurrent?.();
      return { ok: true, path: relPath, digest };
    };
    try {
      const { directory, filename } = parseTargetPath(relPath);
      const destination = await getDestination();
      if (!destination || destination.id !== destinationId) return bad('The linked folder changed. Try again.');
      if (await queryPermission(destination.handle) !== 'granted') return bad('Write access to the linked folder is required.');
      await assertCurrent?.();
      const dir = await destination.handle.getDirectoryHandle(directory, { create: true });
      let existing: FileSystemFileHandle | undefined;
      try { existing = await dir.getFileHandle(filename); }
      catch (err) {
        if (errorName(err) === 'TypeMismatchError') return conflict();
        if (errorName(err) !== 'NotFoundError') throw err;
      }
      if (existing) {
        if (!await equalBytes(await existing.getFile(), blob)) return conflict();
        return await verified();
      }
      await assertCurrent?.();
      const file = await dir.getFileHandle(filename, { create: true });
      // The API has no create-if-absent writer. Check again before opening and
      // after obtaining an exclusive writer in case the file appeared meanwhile.
      const first = await file.getFile();
      if (first.size > 0) {
        if (!await equalBytes(first, blob)) return conflict();
        return await verified();
      }
      const options = { mode: 'exclusive', keepExistingData: true } as const;
      const writable = await file.createWritable(options);
      try {
        const before = await file.getFile();
        if (before.size > 0) {
          await writable.abort();
          if (!await equalBytes(before, blob)) return conflict();
          return await verified();
        }
        await assertCurrent?.();
        await writable.write(blob);
        await assertCurrent?.();
        // Detect changes by external writers before committing the replacement.
        const finalCheck = await file.getFile();
        if (finalCheck.size !== before.size || finalCheck.lastModified !== before.lastModified) {
          await writable.abort();
          return conflict();
        }
        await assertCurrent?.();
        await writable.close();
      } catch (err) {
        try { await writable.abort(); } catch { /* Preserve the original write error. */ }
        throw err;
      }
      if (!await equalBytes(await file.getFile(), blob)) return bad('Could not verify the written file.');
      return await verified();
    } catch (err) {
      return bad(err instanceof Error ? err.message : String(err));
    }
  });
}
