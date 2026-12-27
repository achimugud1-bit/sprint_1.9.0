// Bounded uploads and downloads. Limits are enforced while reading, not only after buffering.
import { ApiError } from '../http/errors.mjs';

export const MAX_TRANSFER_BYTES = 25 * 1024 * 1024;
const SUPPORTED_EXTENSIONS = new Set([
  'pdf', 'csv', 'tsv', 'txt', 'md', 'markdown', 'json', 'log', 'yaml', 'yml',
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif',
]);
// Linear pattern on purpose: nested repeated groups overflow the regex stack on multi-megabyte input.
const BASE64_CHARS = /^[A-Za-z0-9+/]*={0,2}$/;

/** Validates and decodes a workspace upload. Throws typed ApiErrors (never 400 for upstream issues). */
export function decodeWorkspaceUpload(input, { maxBytes = MAX_TRANSFER_BYTES } = {}) {
  const invalid = (message) => new ApiError('INVALID_REQUEST', message);
  const rawName = typeof input?.name === 'string' ? input.name.normalize('NFKC').trim() : '';
  if (!rawName || rawName.includes('/') || rawName.includes('\\') || /[\x00-\x1f\x7f]/.test(rawName)) {
    throw invalid('Choose a file with a valid name.');
  }
  const name = rawName.replace(/[:?*"<>|]/g, '_').slice(0, 180);
  if (!name || name === '.' || name === '..') throw invalid('Choose a file with a valid name.');
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  if (!SUPPORTED_EXTENSIONS.has(extension)) throw invalid('This file type is not supported for browser upload.');
  if (!Number.isInteger(input.inputIndex) || input.inputIndex < 0 || input.inputIndex > 80) {
    throw invalid('Choose a file input from the current page.');
  }
  if (typeof input.base64 !== 'string') throw invalid('The selected file data is invalid.');
  // Reject oversized encodings before decoding (base64 is about 4/3 of the byte size).
  if (input.base64.length > Math.ceil(maxBytes * 4 / 3) + 4) {
    throw new ApiError('TRANSFER_TOO_LARGE', `Browser transfers are limited to ${Math.round(maxBytes / 1024 / 1024)} MB.`, { status: 413 });
  }
  if (input.base64.length % 4 !== 0 || !BASE64_CHARS.test(input.base64)) throw invalid('The selected file data is invalid.');
  const bytes = Buffer.from(input.base64, 'base64');
  if (bytes.toString('base64') !== input.base64) throw invalid('The selected file data is invalid.');
  if (bytes.byteLength > maxBytes) {
    throw new ApiError('TRANSFER_TOO_LARGE', `Browser transfers are limited to ${Math.round(maxBytes / 1024 / 1024)} MB.`, { status: 413 });
  }
  const mimeType = typeof input.mimeType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(input.mimeType)
    ? input.mimeType.slice(0, 120)
    : 'application/octet-stream';
  return { name, mimeType, bytes, inputIndex: input.inputIndex };
}

/** Provider-returned download URLs must be https. Anything else is refused before any fetch. */
export function assertDownloadUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new ApiError('UPSTREAM_UNAVAILABLE', 'The hosted browser returned an invalid download link.'); }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new ApiError('UPSTREAM_UNAVAILABLE', 'The hosted browser returned an invalid download link.');
  }
  return url.href;
}

/**
 * Reads a fetch Response body up to maxBytes. Stops as soon as the limit is crossed.
 * A declared content-length over the limit is refused before reading.
 */
export async function readBounded(response, maxBytes = MAX_TRANSFER_BYTES) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel?.().catch(() => {});
    throw new ApiError('TRANSFER_TOO_LARGE', 'That file is too large to transfer.', { status: 413 });
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new ApiError('TRANSFER_TOO_LARGE', 'That file is too large to transfer.', { status: 413 });
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}
