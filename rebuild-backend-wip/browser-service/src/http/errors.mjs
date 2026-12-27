// Standard API error model. `error` stays a plain string for legacy clients.
// New clients branch on `code`.

export const ERROR_CODES = Object.freeze({
  INVALID_REQUEST: { status: 400, retryable: false },
  NOT_FOUND: { status: 404, retryable: false },
  METHOD_NOT_ALLOWED: { status: 405, retryable: false },
  AUTH_REQUIRED: { status: 401, retryable: false },
  ORIGIN_NOT_ALLOWED: { status: 403, retryable: false },
  PROJECT_NOT_SUPPORTED: { status: 403, retryable: false },
  SESSION_NOT_FOUND: { status: 404, retryable: false },
  SESSION_STATE_CONFLICT: { status: 409, retryable: false },
  TRANSFER_TOO_LARGE: { status: 413, retryable: false },
  ACTION_BLOCKED: { status: 422, retryable: false },
  ACTION_REQUIRES_APPROVAL: { status: 422, retryable: false },
  RATE_LIMITED: { status: 429, retryable: true },
  UPSTREAM_UNAVAILABLE: { status: 502, retryable: true },
  UPSTREAM_TIMEOUT: { status: 504, retryable: true },
  SERVICE_MISCONFIGURED: { status: 503, retryable: false },
  SERVICE_UNAVAILABLE: { status: 503, retryable: true },
  INTERNAL_ERROR: { status: 500, retryable: false },
});

// Expected, client-safe error. Messages here are safe to show to clients.
export class ApiError extends Error {
  constructor(code, message, options = {}) {
    if (!Object.hasOwn(ERROR_CODES, code)) {
      throw new Error(`Unknown error code: ${code}`);
    }
    super(message || code);
    this.name = 'ApiError';
    this.code = code;
    this.status = options.status ?? ERROR_CODES[code].status;
    this.retryable = options.retryable ?? ERROR_CODES[code].retryable;
    if (options.cause) this.cause = options.cause;
    // Seconds a client should wait before retrying. Sent as the Retry-After header when present.
    if (options.retryAfterSeconds !== undefined) this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

// Maps any thrown value to a client-safe error descriptor.
// Unknown errors become INTERNAL_ERROR (500), never 400, and never leak messages.
export function toApiError(err) {
  if (err instanceof ApiError) return err;
  return new ApiError('INTERNAL_ERROR', 'Internal server error', { cause: err });
}

export function errorBody(apiError, requestId) {
  return {
    error: apiError.message,
    code: apiError.code,
    retryable: apiError.retryable,
    requestId,
  };
}
