// Upload and download use cases. Owner check first; provider writes are never retried.
import { ApiError } from '../http/errors.mjs';
import { assertDownloadUrl, decodeWorkspaceUpload, readBounded } from './transfers.mjs';

export const ARCHIVE_ID = 'downloads-zip';
const ARCHIVE_NAME = 'hyperbrowser-downloads.zip';
const ARCHIVE_TYPE = 'application/zip';

export function createTransferService({ provider, browser, sessions, limits, fetchImpl = fetch }) {
  async function readyArchive(identity, sessionId) {
    const status = await provider.downloadsStatus(sessionId);
    if (status.status !== 'completed' || typeof status.downloadsUrl !== 'string') {
      return { status: status.status ?? 'pending', url: null };
    }
    return { status: 'completed', url: assertDownloadUrl(status.downloadsUrl) };
  }

  async function fetchArchive(url) {
    let response;
    try {
      response = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new ApiError(timedOut ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE', 'Could not download the browser archive.', { cause: error });
    }
    if (!response.ok) throw new ApiError('UPSTREAM_UNAVAILABLE', 'Could not download the browser archive.');
    return readBounded(response, limits.maxDownloadBytes);
  }

  async function archiveBytes(identity, sessionId, downloadId) {
    await sessions.ownedLocal(identity, sessionId);
    if (downloadId !== ARCHIVE_ID) throw new ApiError('NOT_FOUND', 'That download is not part of this browser session.');
    const archive = await readyArchive(identity, sessionId);
    if (archive.status !== 'completed') {
      throw new ApiError('SESSION_STATE_CONFLICT', 'The download archive is not ready yet. Try again shortly.');
    }
    return fetchArchive(archive.url);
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
      const archive = await readyArchive(identity, sessionId);
      if (archive.status !== 'completed') return { body: { status: archive.status, downloads: [] } };
      return {
        body: {
          status: 'completed',
          downloads: [{ id: ARCHIVE_ID, filename: ARCHIVE_NAME, mimeType: ARCHIVE_TYPE, size: 0, tooLarge: false }],
        },
      };
    },

    /** Legacy JSON/base64 response. Kept for existing clients. */
    async getDownload(identity, sessionId, downloadId) {
      const bytes = await archiveBytes(identity, sessionId, downloadId);
      return { body: { filename: ARCHIVE_NAME, mimeType: ARCHIVE_TYPE, base64: bytes.toString('base64') } };
    },

    /** Raw-bytes route for clients that prefer a binary response. Same owner check and size bound. */
    async getDownloadContent(identity, sessionId, downloadId) {
      const bytes = await archiveBytes(identity, sessionId, downloadId);
      return {
        raw: bytes,
        headers: {
          'content-type': ARCHIVE_TYPE,
          'content-length': String(bytes.length),
          'content-disposition': `attachment; filename="${ARCHIVE_NAME}"`,
        },
      };
    },
  };
}
