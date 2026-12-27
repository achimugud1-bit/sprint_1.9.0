import { FOLDER_KEYS } from '../data/planConstants.ts';

const RESERVED = /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

export function isFolderKey(value: string): boolean {
  return FOLDER_KEYS.includes(value);
}

export function validateFolderName(name: string): string {
  if (typeof name !== 'string' || name.length > 80 || name !== name.trim()
      || !/^[a-z0-9_-][a-z0-9 _-]*$/i.test(name) || RESERVED.test(name)) {
    throw new Error('Use a simple folder name: letters, numbers, spaces, hyphens or underscores.');
  }
  return name;
}

/** Resolve all six names, including omitted defaults, without silently merging directories. */
export function resolveFolderMap(map: Record<string, string>): Record<string, string> {
  const used = new Map<string, string>();
  return Object.fromEntries(FOLDER_KEYS.map((key) => {
    const candidate = map?.[key];
    let name: string;
    try { name = validateFolderName(candidate === undefined ? key : candidate); }
    catch (err) { throw new Error(`${key}: ${String(err instanceof Error ? err.message : err)}`); }
    const folded = name.toLowerCase();
    const previous = used.get(folded);
    if (previous) throw new Error(`${previous} and ${key} both use “${name}”. Choose distinct folder names.`);
    used.set(folded, key);
    return [key, name];
  }));
}

export function validateFilename(name: string): string {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || name !== name.trim()
      || name.endsWith('.') || /[/\\<>:"|?*\x00-\x1f\x7f]/.test(name) || RESERVED.test(name)
      || new TextEncoder().encode(name).length > 240) {
    throw new Error('The saved filename is not safe to use on disk.');
  }
  return name;
}

/** Disk paths have exactly two components and are relative to the chosen handle. */
export function parseTargetPath(path: string): { directory: string; filename: string } {
  const [directory, filename, ...extra] = path.split('/');
  if (filename === undefined || extra.length) throw new Error('Expected a folder and filename relative to the linked folder.');
  return { directory: validateFolderName(directory), filename: validateFilename(filename) };
}

const MIME_EXTENSIONS: Record<string, string[]> = {
  'image/jpeg': ['jpg', 'jpeg', 'jpe'],
  'image/png': ['png'], 'image/gif': ['gif'], 'image/webp': ['webp'],
  'image/avif': ['avif'], 'image/heic': ['heic'], 'image/heif': ['heif'],
  'image/bmp': ['bmp'], 'image/tiff': ['tiff', 'tif'], 'image/svg+xml': ['svg'],
  'video/mp4': ['mp4', 'm4v'], 'video/quicktime': ['mov'], 'video/webm': ['webm'],
  'video/x-msvideo': ['avi'], 'video/mpeg': ['mpeg', 'mpg'], 'video/x-matroska': ['mkv'],
  'audio/mp4': ['m4a', 'mp4'], 'audio/mpeg': ['mp3'], 'audio/wav': ['wav'],
  'text/csv': ['csv'], 'text/plain': ['txt'], 'text/markdown': ['md', 'markdown'],
  'application/pdf': ['pdf'], 'application/json': ['json'], 'application/zip': ['zip'],
  'application/msword': ['doc'], 'application/vnd.ms-excel': ['xls', 'csv'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
};

export function extForFile(blob: Blob, filename?: string): string {
  const name = filename ?? ('name' in blob && typeof blob.name === 'string' ? blob.name : '');
  const original = /\.([a-z0-9]{1,16})$/i.exec(name)?.[1].toLowerCase();
  const mime = blob.type.toLowerCase().split(';', 1)[0].trim();
  if (original && mime === 'text/plain') return original; // Browsers also use this for CSV, logs and Markdown.
  const extensions = Object.prototype.hasOwnProperty.call(MIME_EXTENSIONS, mime) ? MIME_EXTENSIONS[mime] : undefined;
  if (extensions) return original && extensions.includes(original) ? original : extensions[0];
  return original ?? /^(?:image|video|audio)\/([a-z0-9]{1,16})$/.exec(mime)?.[1] ?? 'bin';
}

export function evidenceFilename(date: string, dayN: number, slug: string, file: Blob, originalName?: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(dayN) || dayN < 1 || dayN > 99) {
    throw new Error('Evidence needs a plan date and day number.');
  }
  const safeSlug = slug.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 120) || 'evidence';
  return validateFilename(`${date}_d${String(dayN).padStart(2, '0')}_${safeSlug}.${extForFile(file, originalName)}`);
}
