import Dexie, { type Table } from 'dexie';
import { getCloudSyncContext } from '../../../../lib/supabase';
import { db } from '../../../../lib/db';

import { WORKSPACE_FILE_LIMIT, workspaceFileError } from '../model/fileValidation';
export { WORKSPACE_FILE_LIMIT, workspaceFileError } from '../model/fileValidation';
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
export async function getWorkspaceScope(): Promise<string> {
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

export async function saveWorkspaceFile(file: File, expectedOwnerScope?: string): Promise<WorkspaceFile> {
  const error = workspaceFileError(file);
  if (error) throw new Error(error);
  const ownerScope = await getWorkspaceScope();
  if (expectedOwnerScope !== undefined && ownerScope !== expectedOwnerScope) {
    throw new Error('The cloud project or account changed before this file could be saved. Please retry.');
  }
  const row: WorkspaceFile = {
    id: crypto.randomUUID(), ownerScope, name: file.name.slice(0, 180),
    type: file.type || 'application/octet-stream', size: file.size,
    updatedAt: Date.now(), data: file.slice(0, file.size, file.type),
  };
  await workspaceDb.files.put(row);
  return row;
}

export async function listWorkspaceFiles(): Promise<Omit<WorkspaceFile, 'data' | 'ownerScope'>[]> {
  const ownerScope = await getWorkspaceScope();
  const rows = await workspaceDb.files.where('ownerScope').equals(ownerScope).toArray();
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  return rows.map(({ data: _data, ownerScope: _ownerScope, ...meta }) => meta);
}

export async function getWorkspaceFile(id: string): Promise<WorkspaceFile | undefined> {
  const ownerScope = await getWorkspaceScope();
  const row = await workspaceDb.files.get(id);
  return row?.ownerScope === ownerScope ? row : undefined;
}

export async function deleteWorkspaceFile(id: string): Promise<void> {
  const ownerScope = await getWorkspaceScope();
  const row = await workspaceDb.files.get(id);
  if (row?.ownerScope === ownerScope) await workspaceDb.files.delete(id);
}
