export const WORKSPACE_FILE_LIMIT = 25 * 1024 * 1024;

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
