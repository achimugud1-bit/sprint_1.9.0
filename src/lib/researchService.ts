// The network side of web research: calls the browser service, which holds the provider key.
// Signed-in only, using the same session as the hosted browser. Kept apart from research.ts so the pure
// logic (sources, limits, citations) can be tested without a network.
import { browserServiceUrl } from './browserService';
import { getBrowserServiceCredential } from './supabase';
import { type ReadResult, type ResearchApi, type ResearchCallError, type ResearchStatus, type SearchHit } from './research';

function callError(code: string, message: string, status = 0): ResearchCallError {
  return Object.assign(new Error(message), { code, status });
}

export async function serviceCall<T>(path: string, init: { method: 'GET' | 'POST'; body?: unknown; timeoutMs: number }): Promise<T> {
  const base = browserServiceUrl();
  if (!base) throw callError('not_configured', 'The web research service is not set up for this app yet.');
  let credential: Awaited<ReturnType<typeof getBrowserServiceCredential>>;
  try {
    credential = await getBrowserServiceCredential();
  } catch {
    throw callError('not_signed_in', 'Sign in to cloud sync to use web research.');
  }
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: init.method,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${credential.accessToken}`,
        'x-supabase-project': credential.projectUrl,
        'x-supabase-anon-key': credential.anonKey,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: 'no-store',
      signal: AbortSignal.timeout(init.timeoutMs),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw callError(timedOut ? 'timeout' : 'unreachable', timedOut ? 'The search took too long.' : 'The web research service did not respond.');
  }
  const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string } & T;
  if (!response.ok) {
    throw callError(body.code ?? 'provider', body.error ?? 'The web research request failed.', response.status);
  }
  return body;
}


/** The service calls the runner uses. Tests replace this with a fake. */

let statusCache: { at: number; value: ResearchStatus } | null = null;
const STATUS_OK_MS = 60_000;
const STATUS_FAIL_MS = 10_000;

export const defaultResearchApi: ResearchApi = {
  async status() {
    if (statusCache && Date.now() - statusCache.at < (statusCache.value.available ? STATUS_OK_MS : STATUS_FAIL_MS)) return statusCache.value;
    let value: ResearchStatus;
    try {
      const body = await serviceCall<{ available: boolean }>('/api/research/status', { method: 'GET', timeoutMs: 8_000 });
      value = body.available ? { available: true } : { available: false, reason: 'not_configured' };
    } catch (error) {
      const code = (error as ResearchCallError).code;
      value = code === 'not_signed_in' ? { available: false, reason: 'not_signed_in' }
        : code === 'not_configured' ? { available: false, reason: 'not_configured' }
          : { available: false, reason: 'unreachable' };
    }
    statusCache = { at: Date.now(), value };
    return value;
  },
  async search(query) {
    const body = await serviceCall<{ results: SearchHit[] }>('/api/research/search', { method: 'POST', body: { query }, timeoutMs: 25_000 });
    return body.results;
  },
  async read(urls) {
    const body = await serviceCall<{ sources: ReadResult[] }>('/api/research/read', { method: 'POST', body: { urls }, timeoutMs: 40_000 });
    return body.sources;
  },
};



