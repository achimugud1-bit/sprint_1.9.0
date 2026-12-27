import Dexie, { type Table } from 'dexie';
import { getCloudSyncContext } from '../../../../lib/supabase.ts';
import { db } from '../../../../lib/db.ts';

export const WORKSPACE_FILE_LIMIT = 25 * 1024 * 1024;
const CLOUD_OWNER_KEY = 'cloudSyncOwner';
const DEVICE_ONLY_SCOPE = 'device:unclaimed';

export interface WorkspaceFile {
  id: string;
  ownerScope: string;
  name: string;
  type: string;
  size: number;
  updatedAt: number;
  data: Blob;
}

async function lastVerifiedScope(): Promise<string> {
  const owner = await db.kv.get(CLOUD_OWNER_KEY);
  return typeof owner?.value === 'string' && owner.value ? owner.value : DEVICE_ONLY_SCOPE;
}

/**
 * CloudSyncContext is deliberately checked before falling back to the device scope.
 * An account/project ownership mismatch throws and therefore cannot fall through
 * to another account's cached workspace files.
 */
async function activeWorkspaceScope(): Promise<string> {
  const context = await getCloudSyncContext();
  return context?.scope ?? lastVerifiedScope();
}

class WorkspaceDB extends Dexie {
  declare files: Table<WorkspaceFile, string>;

  constructor() {
    super('sprint-command-ai-workspace');
    this.version(1).stores({ files: 'id, updatedAt, name' });
    this.version(2).stores({ files: 'id, ownerScope, updatedAt, name' }).upgrade(async (transaction) => {
      // Preserve existing files and attach them to the already-verified local owner.
      // If the device has never had a cloud owner, keep them device-only.
      const ownerScope = await lastVerifiedScope();
      await transaction.table('files').toCollection().modify((row: WorkspaceFile) => {
        if (typeof row.ownerScope !== 'string' || !row.ownerScope) row.ownerScope = ownerScope;
      });
    });
  }
}

const workspaceDb = new WorkspaceDB();

export function workspaceFileError(file: Pick<File, 'name' | 'type' | 'size'>): string | null {
  const extension = file.name.split('.').pop()?.toLowerCase();
  const supported = ['pdf', 'csv', 'tsv', 'txt', 'md', 'markdown', 'json', 'log', 'yaml', 'yml'];
  const textMime = ['application/pdf', 'text/csv', 'text/tab-separated-values', 'text/plain', 'application/json', 'text/markdown', 'text/yaml', 'application/x-yaml'];
  if (!(file.type.startsWith('image/') || supported.includes(extension ?? '') || textMime.includes(file.type))) {
    return 'Choose an image, PDF, or supported text document.';
  }
  if (file.size > WORKSPACE_FILE_LIMIT) return 'Files must be 25 MB or smaller.';
  return null;
}

export async function saveWorkspaceFile(file: File): Promise<WorkspaceFile> {
  const error = workspaceFileError(file);
  if (error) throw new Error(error);
  const ownerScope = await activeWorkspaceScope();
  const row: WorkspaceFile = {
    id: crypto.randomUUID(), ownerScope, name: file.name.slice(0, 180),
    type: file.type || 'application/octet-stream', size: file.size,
    updatedAt: Date.now(), data: file.slice(0, file.size, file.type),
  };
  await workspaceDb.files.put(row);
  return row;
}

export async function listWorkspaceFiles(): Promise<Omit<WorkspaceFile, 'data' | 'ownerScope'>[]> {
  const ownerScope = await activeWorkspaceScope();
  const rows = await workspaceDb.files.where('ownerScope').equals(ownerScope).toArray();
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  return rows.map(({ data: _data, ownerScope: _ownerScope, ...meta }) => meta);
}

export async function getWorkspaceFile(id: string): Promise<WorkspaceFile | undefined> {
  const ownerScope = await activeWorkspaceScope();
  const row = await workspaceDb.files.get(id);
  return row?.ownerScope === ownerScope ? row : undefined;
}

export async function deleteWorkspaceFile(id: string): Promise<void> {
  const ownerScope = await activeWorkspaceScope();
  const row = await workspaceDb.files.get(id);
  if (row?.ownerScope === ownerScope) await workspaceDb.files.delete(id);
}
