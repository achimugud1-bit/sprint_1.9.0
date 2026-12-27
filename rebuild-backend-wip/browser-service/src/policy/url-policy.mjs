// URL policy for the hosted browser: public http(s) only.
// assertPublicUrl is synchronous: scheme, credentials, IP literals (the full classifier in
// src/net/ip-policy.mjs, with no separate partial list), and reserved local names.
// assertNavigableUrl adds DNS: every address the name resolves to must be public, or the URL is refused.
// The hosted browser's own DNS lookups and redirects are NOT controlled by this file; see README
// "DNS protections and the remote-browser limitation".
import { isIP } from 'node:net';
import { ApiError } from '../http/errors.mjs';
import { isPublicAddress } from '../net/ip-policy.mjs';
import { defaultResolve } from '../net/safe-fetch.mjs';

// Names that refer to the local machine or internal networks, regardless of DNS.
const BLOCKED_HOST = /^(?:localhost|.*\.(?:localhost|local|internal)|metadata\.google\.internal)$/i;

const blockedError = () => new ApiError('ACTION_BLOCKED',
  'That address is not allowed in the hosted browser. Use a public HTTP or HTTPS website.');

/** The hostname without IPv6 brackets, lower-cased. WHATWG URL parsing has already normalized IPv4 forms. */
function hostOf(url) {
  return url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

/** Returns the normalized href for an allowed URL, or throws ACTION_BLOCKED / INVALID_REQUEST. */
export function assertPublicUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) throw new ApiError('INVALID_REQUEST', 'Enter a complete web address.');
  let url;
  try { url = new URL(value); } catch { throw new ApiError('INVALID_REQUEST', 'Enter a complete web address.'); }
  const host = hostOf(url);
  if (!['http:', 'https:'].includes(url.protocol) || !host || url.username || url.password) throw blockedError();
  // Every IP literal, v4 or v6, is decided by the one full classifier. Nothing returns early before it.
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw blockedError();
    return url.href;
  }
  if (BLOCKED_HOST.test(host)) throw blockedError();
  return url.href;
}

/**
 * assertPublicUrl plus DNS: every resolved address must be public.
 * A name that cannot be resolved is INVALID_REQUEST (a bad address, not a policy decision).
 * A name that resolves to any non-public address is ACTION_BLOCKED, with no address in the message.
 */
export async function assertNavigableUrl(value, { resolve = defaultResolve, isPublic = isPublicAddress } = {}) {
  const href = assertPublicUrl(value);
  const host = hostOf(new URL(href));
  if (isIP(host)) {
    // Already decided by assertPublicUrl with the same classifier; re-checked here so a caller
    // that injects a different `isPublic` still cannot approve a literal the classifier refuses.
    if (!isPublic(host) || !isPublicAddress(host)) throw blockedError();
    return href;
  }
  let answers;
  try {
    answers = await resolve(host);
  } catch {
    throw new ApiError('INVALID_REQUEST', 'That website could not be found.');
  }
  if (!Array.isArray(answers) || !answers.length) throw new ApiError('INVALID_REQUEST', 'That website could not be found.');
  if (!answers.every((answer) => isPublic(answer.address) && isPublicAddress(answer.address))) throw blockedError();
  return href;
}
