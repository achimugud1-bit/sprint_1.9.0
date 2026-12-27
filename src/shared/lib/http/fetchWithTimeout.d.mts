export class RequestTimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(timeoutMs: number, cause?: unknown);
}
export function fetchWithTimeout(
  input: RequestInfo | URL,
  init?: RequestInit,
  timeoutMs?: number,
  fetchImpl?: typeof fetch,
): Promise<Response>;
