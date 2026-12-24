export const MAX_BROWSER_TRANSFER_BYTES = 25 * 1024 * 1024;
export const MAX_UPLOAD_BODY_BYTES = Math.ceil(MAX_BROWSER_TRANSFER_BYTES * 4 / 3) + 32_000;

const SUPPORTED_EXTENSIONS = new Set([
  'pdf', 'csv', 'tsv', 'txt', 'md', 'markdown', 'json', 'log', 'yaml', 'yml',
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif',
]);

export function decodeWorkspaceUpload(input) {
  const rawName = typeof input?.name === 'string' ? input.name.normalize('NFKC').trim() : '';
  if (!rawName || rawName.includes('/') || rawName.includes('\\') || /[\x00-\x1f\x7f]/.test(rawName)) {
    throw new Error('Choose a file with a valid name.');
  }
  const name = rawName.replace(/[:?*"<>|]/g, '_').slice(0, 180);
  if (!name || name === '.' || name === '..') throw new Error('Choose a file with a valid name.');
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  if (!SUPPORTED_EXTENSIONS.has(extension)) throw new Error('This file type is not supported for browser upload.');
  if (!Number.isInteger(input.inputIndex) || input.inputIndex < 0 || input.inputIndex > 80) {
    throw new Error('Choose a file input from the current page.');
  }
  if (typeof input.base64 !== 'string') throw new Error('The selected file data is invalid.');
  if (input.base64.length > MAX_UPLOAD_BODY_BYTES - 32_000) throw new Error('Browser transfers are limited to 25 MB.');
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.base64)) {
    throw new Error('The selected file data is invalid.');
  }
  const bytes = Buffer.from(input.base64, 'base64');
  if (bytes.toString('base64') !== input.base64) throw new Error('The selected file data is invalid.');
  if (bytes.byteLength > MAX_BROWSER_TRANSFER_BYTES) throw new Error('Browser transfers are limited to 25 MB.');
  const mimeType = typeof input.mimeType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(input.mimeType)
    ? input.mimeType.slice(0, 120) : 'application/octet-stream';
  return { name, mimeType, bytes, inputIndex: input.inputIndex };
}
