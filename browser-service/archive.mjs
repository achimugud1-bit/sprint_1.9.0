import { MAX_BROWSER_TRANSFER_BYTES } from './transfers.mjs';

// Fetches the hosted browser download archive without ever holding more than the workspace limit.
// The limit is enforced while streaming: Content-Length is only a fast early refusal, never the
// sole check. Any refusal, interruption, or timeout throws and returns no bytes, so partial data is
// never handed to the caller. Refused and failed bodies are cancelled so the upstream transfer stops.

export const ARCHIVE_TIMEOUT_MS = 30_000;

const MESSAGES = {
  unavailable: 'Could not download the browser archive.',
  tooLarge: 'The download archive exceeds the 25 MB workspace limit.',
  interrupted: 'The browser archive download was interrupted. Try again.',
  timedOut: 'The browser archive download timed out. Try again.',
  incomplete: 'The browser archive download was incomplete. Try again.',
  cancelled: 'The browser archive download was cancelled.',
};

export class ArchiveTransferError extends Error {
  constructor(code) {
    super(MESSAGES[code]);
    this.name = 'ArchiveTransferError';
    this.code = code;
    this.status = 400;
  }
}

// Returns the declared length only when it is a single plain decimal number and the body is not
// content-encoded (for encoded bodies Content-Length counts compressed bytes, so it proves nothing).
// A malformed or duplicated value is ignored rather than trusted.
function declaredLength(response) {
  const encoding = response.headers.get('content-encoding');
  if (encoding && encoding.trim().toLowerCase() !== 'identity') return null;
  const raw = response.headers.get('content-length');
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!/^\d{1,15}$/.test(trimmed)) return null;
  return Number(trimmed);
}

async function cancelBody(response) {
  try { await response.body?.cancel(); } catch { /* already closed or errored */ }
}

function classifyFailure(error, signal) {
  if (error instanceof ArchiveTransferError) return error;
  if (signal?.aborted) return new ArchiveTransferError(signal.reason?.name === 'TimeoutError' ? 'timedOut' : 'cancelled');
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return new ArchiveTransferError('timedOut');
  return new ArchiveTransferError('interrupted');
}

// Reads a successful response body with a hard byte cap. Throws ArchiveTransferError on refusal,
// interruption, timeout, or a length mismatch; never returns a partial buffer.
export async function readArchiveBounded(response, { maxBytes = MAX_BROWSER_TRANSFER_BYTES, signal } = {}) {
  const declared = declaredLength(response);
  if (declared !== null && declared > maxBytes) {
    await cancelBody(response);
    throw new ArchiveTransferError('tooLarge');
  }
  if (!response.body) {
    if (declared) throw new ArchiveTransferError('incomplete');
    return Buffer.alloc(0);
  }

  if (signal?.aborted) {
    await cancelBody(response);
    throw classifyFailure(null, signal);
  }
  const reader = response.body.getReader();
  // Cancelling a reader resolves a pending read as done, so an abort must be checked explicitly below.
  const onAbort = () => { reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener('abort', onAbort, { once: true });
  const chunks = [];
  let total = 0;
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw classifyFailure(null, signal);
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new ArchiveTransferError('tooLarge');
      chunks.push(Buffer.from(value));
    }
    finished = true;
  } catch (error) {
    throw classifyFailure(error, signal);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!finished) await reader.cancel().catch(() => {});
  }
  if (declared !== null && total !== declared) throw new ArchiveTransferError('incomplete');
  return Buffer.concat(chunks, total);
}

// Fetches the archive. One signal covers the request, headers, and body; `signal` lets the caller cancel.
export async function fetchBrowserArchive(url, {
  timeoutMs = ARCHIVE_TIMEOUT_MS,
  maxBytes = MAX_BROWSER_TRANSFER_BYTES,
  signal,
  fetchImpl = fetch,
} = {}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
  if (combined.aborted) throw classifyFailure(null, combined);
  let response;
  try {
    response = await fetchImpl(url, { signal: combined });
  } catch (error) {
    if (combined.aborted) throw classifyFailure(error, combined);
    throw new ArchiveTransferError('unavailable');
  }
  if (!response.ok) {
    await cancelBody(response);
    throw new ArchiveTransferError('unavailable');
  }
  return readArchiveBounded(response, { maxBytes, signal: combined });
}
