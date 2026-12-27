// Upload and download use cases. Owner check first; provider writes are never retried.
// Downloads go through the pinned, redirect-checked fetcher (src/net/safe-fetch.mjs).
// The raw route streams: bytes are forwarded as they arrive, under a byte limit and a total deadline.
import { Transform } from 'node:stream';
import { ApiError } from '../http/errors.mjs';
import { createSafeFetcher, ResolutionError, UnsafeDestinationError } from '../net/safe-fetch.mjs';
import { assertDownloadUrl, decodeWorkspaceUpload } from './transfers.mjs';

export const ARCHIVE_ID = 'downloads-zip';
const ARCHIVE_NAME = 'hyperbrowser-downloads.zip';
const ARCHIVE_TYPE = 'application/zip';
export const HEADERS_TIMEOUT_MS = 30_000;
export const STREAM_DEADLINE_MS = 120_000;

/** Maps fetcher failures to contract errors. Destination details are never shown to the client. */
export function mapArchiveFetchError(error) {
  if (error instanceof ApiError) return error;
  if (error instanceof UnsafeDestinationError || error instanceof ResolutionError) {
    return new ApiError('UPSTREAM_UNAVAILABLE', 'The hosted browser returned a download link that cannot be used.', { cause: error });
  }
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return new ApiError('UPSTREAM_TIMEOUT', 'Timed out downloading the browser archive. Try again shortly.', { cause: error });
  }
  return new ApiError('UPSTREAM_UNAVAILABLE', 'Could not download the browser archive.', { cause: error });
}

/**
 * Wraps a source stream so that it fails once more than maxBytes pass through, or when the total
 * deadline passes. Destroying the returned stream destroys the source (client disconnect).
 */
export function boundedStream(source, { maxBytes, deadlineMs = STREAM_DEADLINE_MS }) {
  let total = 0;
  const bounded = new Transform({
    transform(chunk, _encoding, callback) {
      total += chunk.length;
      if (total > maxBytes) {
        callback(new ApiError('TRANSFER_TOO_LARGE', 'That file is too large to transfer.', { status: 413 }));
        return;
      }
      callback(null, chunk);
    },
  });
  const timer = setTimeout(() => {
    const error = new ApiError('UPSTREAM_TIMEOUT', 'The download took too long. Try again shortly.');
    bounded.destroy(error);
  }, deadlineMs);
  bounded.on('close', () => clearTimeout(timer));
  source.on('error', (error) => bounded.destroy(error));
  source.pipe(bounded);
  bounded.on('close', () => { if (!source.destroyed) source.destroy(); });
  return bounded;
}

/** Reads a stream into a buffer, failing as soon as the limit is crossed. */
async function readStreamBounded(source, { maxBytes, deadlineMs }) {
  const body = boundedStream(source, { maxBytes, deadlineMs });
  const chunks = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export function createTransferService({
  provider,
  browser,
  sessions,
  limits,
  fetcher = createSafeFetcher(),
  headersTimeoutMs = HEADERS_TIMEOUT_MS,
  streamDeadlineMs = STREAM_DEADLINE_MS,
}) {
  /**
   * The archive's real size, from a one-byte ranged GET (Content-Range total, or Content-Length when the
   * server ignores the range). Returns null when the size cannot be determined. The body is never read.
   */
  async function probeArchiveSize(url) {
    let response;
    try {
      response = await fetcher.get(url, { headers: { 'accept-encoding': 'identity', range: 'bytes=0-0' }, headersTimeoutMs });
    } catch {
      return null;
    }
    try {
      if (response.status < 200 || response.status > 299) return null;
      const range = response.headers['content-range'];
      const total = typeof range === 'string' ? /\/(\d+)\s*$/.exec(range) : null;
      if (response.status === 206 && total) return Number(total[1]);
      if (response.status === 200) {
        const header = response.headers['content-length'];
        return typeof header === 'string' && /^\d+$/.test(header) ? Number(header) : null;
      }
      return null;
    } finally {
      response.body.destroy();
    }
  }

  async function readyArchive(sessionId) {
    const status = await provider.downloadsStatus(sessionId);
    if (status.status !== 'completed' || typeof status.downloadsUrl !== 'string') {
      return { status: status.status ?? 'pending', url: null };
    }
    return { status: 'completed', url: assertDownloadUrl(status.downloadsUrl) };
  }

  /**
   * Owner check, then provider readiness, then a pinned GET. Returns the upstream response
   * with a status and a declared length already checked. The caller owns the body stream.
   */
  async function openArchive(identity, sessionId, downloadId) {
    await sessions.ownedLocal(identity, sessionId);
    if (downloadId !== ARCHIVE_ID) throw new ApiError('NOT_FOUND', 'That download is not part of this browser session.');
    const archive = await readyArchive(sessionId);
    if (archive.status !== 'completed') {
      throw new ApiError('SESSION_STATE_CONFLICT', 'The download archive is not ready yet. Try again shortly.');
    }
    let response;
    try {
      response = await fetcher.get(archive.url, { headers: { 'accept-encoding': 'identity' }, headersTimeoutMs });
    } catch (error) {
      throw mapArchiveFetchError(error);
    }
    if (response.status < 200 || response.status > 299) {
      response.body.resume();
      throw new ApiError('UPSTREAM_UNAVAILABLE', 'Could not download the browser archive.');
    }
    const declared = Number(response.headers['content-length']);
    if (Number.isFinite(declared) && declared > limits.maxDownloadBytes) {
      response.body.destroy();
      throw new ApiError('TRANSFER_TOO_LARGE', 'The download archive exceeds the 25 MB workspace limit.', { status: 413 });
    }
    return response;
  }

  return {
    async upload(identity, sessionId, body) {
      const state = await sessions.ownedLocal(identity, sessionId);
      const file = decodeWorkspaceUpload(body, { maxBytes: limits.maxUploadBytes });
      const count = await browser.fileInputCount(state.handle);
      if (file.inputIndex >= count) {
        throw new ApiError('SESSION_STATE_CONFLICT', 'That file input is no longer on the page. Inspect the page and try again.');
      }
      const remotePath = (await provider.uploadFile(sessionId, file)) ?? `/tmp/uploads/${file.name}`;
      await browser.attachFile(state.handle, file.inputIndex, remotePath);
      return { body: { page: await browser.inspect(state.handle), fileName: file.name } };
    },

    async listDownloads(identity, sessionId) {
      await sessions.ownedLocal(identity, sessionId);
      const archive = await readyArchive(sessionId);
      if (archive.status !== 'completed') return { body: { status: archive.status, downloads: [] } };
      // Report only what was measured. When the size is unknown, size and tooLarge are null, never a guess.
      const size = await probeArchiveSize(archive.url);
      return {
        body: {
          status: 'completed',
          downloads: [{
            id: ARCHIVE_ID,
            filename: ARCHIVE_NAME,
            mimeType: ARCHIVE_TYPE,
            size,
            tooLarge: size === null ? null : size > limits.maxDownloadBytes,
          }],
        },
      };
    },

    /** Legacy JSON/base64 response. Kept for existing clients; still bounded while reading. */
    async getDownload(identity, sessionId, downloadId) {
      const response = await openArchive(identity, sessionId, downloadId);
      const bytes = await readStreamBounded(response.body, { maxBytes: limits.maxDownloadBytes, deadlineMs: streamDeadlineMs });
      return { body: { filename: ARCHIVE_NAME, mimeType: ARCHIVE_TYPE, base64: bytes.toString('base64') } };
    },

    /**
     * Raw bytes, streamed. Returns a stream result for the HTTP layer to pipe with backpressure.
     * Owner check, readiness and declared-size checks all happen before the first byte is sent.
     */
    async getDownloadContent(identity, sessionId, downloadId) {
      const response = await openArchive(identity, sessionId, downloadId);
      const declared = Number(response.headers['content-length']);
      return {
        stream: {
          status: 200,
          headers: {
            'content-type': ARCHIVE_TYPE,
            'content-disposition': `attachment; filename="${ARCHIVE_NAME}"`,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            ...(Number.isFinite(declared) ? { 'content-length': String(declared) } : {}),
          },
          body: boundedStream(response.body, { maxBytes: limits.maxDownloadBytes, deadlineMs: streamDeadlineMs }),
        },
      };
    },
  };
}

