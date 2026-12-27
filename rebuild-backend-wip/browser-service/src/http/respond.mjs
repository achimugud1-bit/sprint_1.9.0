// Response and request-body helpers. Bodies are size-capped while streaming.
import { ApiError } from './errors.mjs';

export function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(status === 204 ? '' : JSON.stringify(body));
}

/** Reads a JSON body with a byte cap enforced while reading. Empty body is {}. */
export async function readJsonBody(req, maxBytes) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ApiError('TRANSFER_TOO_LARGE', 'Request is too large.', { status: 413 });
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new ApiError('TRANSFER_TOO_LARGE', 'Request is too large.', { status: 413 });
    }
    chunks.push(chunk);
  }
  if (total === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ApiError('INVALID_REQUEST', 'Request JSON is invalid.');
  }
}
