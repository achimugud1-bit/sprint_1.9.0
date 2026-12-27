// Outbound GET for provider-supplied links. Destinations are checked, then the connection is pinned:
//   1. resolve the hostname once,
//   2. refuse the request if ANY returned address is not public,
//   3. connect to the first validated address via a `lookup` override, so the socket cannot
//      be redirected to a second, unchecked DNS answer (no DNS rebinding between check and connect),
//   4. follow redirects manually and repeat steps 1-3 for every hop.
// TLS still verifies the certificate against the hostname.
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { isPublicAddress } from './ip-policy.mjs';

export class UnsafeDestinationError extends Error {
  constructor(message = 'Destination is not allowed.') { super(message); this.name = 'UnsafeDestinationError'; }
}
export class ResolutionError extends Error {
  constructor(message = 'Destination could not be resolved.', options) { super(message, options); this.name = 'ResolutionError'; }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const DEFAULT_PORTS = [80, 443];

/** Real resolver: every A and AAAA answer, verbatim. */
export async function defaultResolve(hostname) {
  try {
    const answers = await dnsLookup(hostname, { all: true, verbatim: true });
    return answers.map(({ address, family }) => ({ address, family }));
  } catch (error) {
    throw new ResolutionError('Destination could not be resolved.', { cause: error });
  }
}

/** Real transport: connects to the pinned address and never performs its own DNS lookup. */
export function pinnedRequest(url, { address, family, headers, signal, headersTimeoutMs }) {
  const lib = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = lib(url, {
      method: 'GET',
      headers,
      signal,
      lookup: (_host, options, callback) => {
        if (options?.all) callback(null, [{ address, family }]);
        else callback(null, address, family);
      },
    }, (res) => { clearTimeout(timer); resolve(res); });
    // Bounds the wait for response headers only. The body is bounded by the caller's own deadline.
    const timer = headersTimeoutMs ? setTimeout(() => {
      const error = new Error('Timed out waiting for response headers.');
      error.name = 'TimeoutError';
      req.destroy(error);
    }, headersTimeoutMs) : null;
    req.on('error', (error) => { clearTimeout(timer); reject(error); });
    req.end();
  });
}

export function createSafeFetcher({
  resolve = defaultResolve,
  transport = pinnedRequest,
  isPublic = isPublicAddress,
  allowedPorts = DEFAULT_PORTS,
  maxRedirects = 3,
} = {}) {
  /** Validates one hop and returns the single address to connect to. */
  async function validate(url) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new UnsafeDestinationError('Only http and https are allowed.');
    if (url.username || url.password) throw new UnsafeDestinationError('Credentials in URLs are not allowed.');
    const port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
    if (!allowedPorts.includes(port)) throw new UnsafeDestinationError('That port is not allowed.');
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!host) throw new UnsafeDestinationError('A host is required.');
    const candidates = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host);
    if (!candidates.length) throw new ResolutionError('Destination could not be resolved.');
    // Every answer must be public, not just the first one. A mixed answer set is refused.
    if (!candidates.every((c) => isPublic(c.address))) throw new UnsafeDestinationError('Destination is not allowed.');
    return candidates[0];
  }

  /**
   * GET with redirect validation. Returns { status, headers, body, finalUrl }.
   * `body` is the upstream stream; the caller owns it and must consume or destroy it.
   */
  async function get(input, { headers = {}, signal, headersTimeoutMs } = {}) {
    let url = new URL(input);
    for (let hop = 0; ; hop += 1) {
      const target = await validate(url);
      const response = await transport(url, { ...target, headers, signal, headersTimeoutMs });
      if (REDIRECTS.has(response.statusCode) && response.headers.location) {
        response.resume(); // discard the redirect body
        if (hop >= maxRedirects) throw new UnsafeDestinationError('Too many redirects.');
        url = new URL(response.headers.location, url);
        continue;
      }
      return { status: response.statusCode, headers: response.headers, body: response, finalUrl: url.href };
    }
  }

  return { get, validate };
}
