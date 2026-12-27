// Supabase identity: project pin check, then user-JWT verification with the public/anon key.
// The service-role key is never read or sent here.
import { normalizeProjectOrigin } from '../config/index.mjs';
import { ApiError } from '../http/errors.mjs';

const MAX_TOKEN_CHARS = 8192;
const MAX_ANON_KEY_CHARS = 512;

/** Validates x-supabase-project against the server pin. Runs before any auth or provider call. */
export function checkProjectHeader(headerValue, pinnedOrigin) {
  if (!pinnedOrigin) {
    throw new ApiError('SERVICE_MISCONFIGURED', 'Browser service is not configured.');
  }
  const origin = typeof headerValue === 'string' ? normalizeProjectOrigin(headerValue) : null;
  if (!origin) {
    throw new ApiError('AUTH_REQUIRED', 'Sign in to cloud sync before opening the browser.');
  }
  if (origin !== pinnedOrigin) {
    throw new ApiError(
      'PROJECT_NOT_SUPPORTED',
      'This cloud project is not supported by the browser service. Use the official Sprint Command project.',
    );
  }
  return origin;
}

export function parseBearer(authorization) {
  if (typeof authorization !== 'string') return null;
  const match = authorization.match(/^Bearer (\S+)$/i);
  if (!match || match[1].length > MAX_TOKEN_CHARS) return null;
  return match[1];
}

/**
 * Creates an authenticator bound to the server config.
 * Returns an identity: { userId, origin, anonKey, accessToken }.
 * The identity must never be logged or returned to clients.
 */
export function createAuthenticator({ config, fetchImpl = fetch }) {
  return async function authenticate(headers) {
    const origin = checkProjectHeader(headers['x-supabase-project'], config.supabase.projectOrigin);
    const anonKey = headers['x-supabase-anon-key'];
    const token = parseBearer(headers.authorization);
    if (typeof anonKey !== 'string' || !anonKey || anonKey.length > MAX_ANON_KEY_CHARS || !token) {
      throw new ApiError('AUTH_REQUIRED', 'Sign in to cloud sync before opening the browser.');
    }
    let response;
    try {
      response = await fetchImpl(`${origin}/auth/v1/user`, {
        headers: { apikey: anonKey, authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(config.timeouts.authMs),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new ApiError('UPSTREAM_TIMEOUT', 'Cloud sign-in check timed out. Try again shortly.', { cause: error });
      }
      throw new ApiError('UPSTREAM_UNAVAILABLE', 'Cloud sign-in check is unavailable. Try again shortly.', { cause: error });
    }
    if (response.status === 401 || response.status === 403) {
      throw new ApiError('AUTH_REQUIRED', 'Your cloud session could not be verified. Sign in again.');
    }
    if (!response.ok) {
      throw new ApiError('UPSTREAM_UNAVAILABLE', 'Cloud sign-in check is unavailable. Try again shortly.');
    }
    const user = await response.json().catch(() => null);
    if (!user || typeof user.id !== 'string' || !user.id) {
      throw new ApiError('AUTH_REQUIRED', 'Your cloud session could not be verified.');
    }
    return Object.freeze({ userId: user.id, origin, anonKey, accessToken: token });
  };
}
