// URL policy for the hosted browser: public http(s) only.
// assertPublicUrl is synchronous: scheme, credentials, literal addresses, and local names.
// assertNavigableUrl adds DNS: every address the name resolves to must be public, or the URL is refused.
// Navigation by the hosted browser itself (its own connections and redirects) cannot be pinned from here;
// see README "Known limitations".
import { isIP } from 'node:net';
import { ApiError } from '../http/errors.mjs';
import { isPublicAddress } from '../net/ip-policy.mjs';
import { defaultResolve } from '../net/safe-fetch.mjs';

const BLOCKED_HOST = /^(?:localhost|.*\.(?:localhost|local|internal)|metadata\.google\.internal)$/i;

function isPrivateIpv4(host) {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return false;
  const [a, b, c] = parts;
  return a === 0 || a === 10 || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 192 && (b === 0 || b === 168))
    || (a === 198 && (b === 18 || b === 19 || b === 51))
    || (a === 203 && b === 0 && c === 113)
    || a >= 224;
}

/** Returns the normalized href for an allowed URL, or throws ACTION_BLOCKED. */
export function assertPublicUrl(value) {
  const blocked = () => new ApiError('ACTION_BLOCKED',
    'That address is not allowed in the hosted browser. Use a public HTTP or HTTPS website.');
  if (typeof value !== 'string' || value.length > 2048) throw new ApiError('INVALID_REQUEST', 'Enter a complete web address.');
  let url;
  try { url = new URL(value); } catch { throw new ApiError('INVALID_REQUEST', 'Enter a complete web address.'); }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const isIpv6 = host.includes(':');
  const mapped = host.startsWith('::ffff:') ? host.slice(7) : '';
  if (!['http:', 'https:'].includes(url.protocol) || !host || url.username || url.password
    || BLOCKED_HOST.test(host) || isPrivateIpv4(host) || isPrivateIpv4(mapped) || host === '::1'
    || (isIpv6 && (host === '::' || host.startsWith('::ffff:') || host.startsWith('fc') || host.startsWith('fd')
      || host.startsWith('ff') || /^fe[89ab]/.test(host)))) {
    throw blocked();
  }
  return url.href;
}

/**
 * assertPublicUrl plus DNS: every resolved address must be public.
 * A name that cannot be resolved is INVALID_REQUEST (a bad address, not a policy decision).
 * A name that resolves to any non-public address is ACTION_BLOCKED, with no address in the message.
 */
export async function assertNavigableUrl(value, { resolve = defaultResolve, isPublic = isPublicAddress } = {}) {
  const href = assertPublicUrl(value);
  const host = new URL(href).hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return href; // literal addresses were checked above
  let answers;
  try {
    answers = await resolve(host);
  } catch {
    throw new ApiError('INVALID_REQUEST', 'That website could not be found.');
  }
  if (!answers.length) throw new ApiError('INVALID_REQUEST', 'That website could not be found.');
  if (!answers.every((answer) => isPublic(answer.address))) {
    throw new ApiError('ACTION_BLOCKED', 'That address is not allowed in the hosted browser. Use a public HTTP or HTTPS website.');
  }
  return href;
}
