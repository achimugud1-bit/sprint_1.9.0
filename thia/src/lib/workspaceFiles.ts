import Dexie, { type Table } from 'dexie';

export const WORKSPACE_FILE_LIMIT = 25 * 1024 * 1024;

export interface WorkspaceFile {
  id: string;
  name: string;
  type: string;
  size: number;
  updatedAt: number;
  data: Blob;
}

class WorkspaceDB extends Dexie {
  files!: Table<WorkspaceFile, string>;

  constructor() {
    super('sprint-command-ai-workspace');
    this.version(1).stores({ files: 'id, updatedAt, name' });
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
  const row: WorkspaceFile = {
    id: crypto.randomUUID(), name: file.name.slice(0, 180), type: file.type || 'application/octet-stream',
    size: file.size, updatedAt: Date.now(), data: file.slice(0, file.size, file.type),
  };
  await workspaceDb.files.put(row);
  return row;
}

export async function listWorkspaceFiles(): Promise<Omit<WorkspaceFile, 'data'>[]> {
  const rows = await workspaceDb.files.orderBy('updatedAt').reverse().toArray();
  return rows.map(({ data: _data, ...meta }) => meta);
}

export function getWorkspaceFile(id: string): Promise<WorkspaceFile | undefined> {
  return workspaceDb.files.get(id);
}

export async function deleteWorkspaceFile(id: string): Promise<void> {
  await workspaceDb.files.delete(id);
}
