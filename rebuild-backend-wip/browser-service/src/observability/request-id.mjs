import { randomBytes } from 'node:crypto';

const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;

// Accepts a caller-supplied request id only if it is short and safe; otherwise generates one.
export function resolveRequestId(incoming) {
  if (typeof incoming === 'string' && SAFE_ID.test(incoming)) return incoming;
  return randomBytes(12).toString('hex');
}
