import { getBrowserServiceCredential } from './supabase';
import { browserOrigin, isBrowserSiteTrusted, recordBrowserActivity, type BrowserActionName } from './browserPreferences';
import { stripAnsiCodes, summarizeBrowserError } from './browserErrors';
import { fetchWithTimeout } from '../../../shared/lib/http/fetchWithTimeout.mjs';
import type { BrowserPageState, BrowserControl, BrowserSession, BrowserDownload, BrowserScreenshot, BrowserAction, BrowserActionResult } from '../../../shared/types/browser';
export type { BrowserPageState, BrowserControl, BrowserSession, BrowserDownload, BrowserScreenshot, BrowserAction, BrowserActionResult } from '../../../shared/types/browser';

export const WRITE_BROWSER_ACTIONS: ReadonlySet<BrowserAction['action']> = new Set(['click', 'click_text', 'click_at', 'type', 'press_key', 'select_option']);

const SESSION_EVENT = 'sc:browser-session';
let lastPageUrl: string | null = null;

/** Address of the page Thiã last saw, used to decide whether follow-up commands are allowed. */
export function lastBrowserPageUrl(): string | null { return lastPageUrl; }
const PAGE_EVENT = 'sc:browser-page';
const SESSION_KEY = 'sc.browser.session:';
const MAX_BROWSER_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const MAX_BROWSER_UPLOAD_BYTES = 25 * 1024 * 1024;

async function browserResponseError(response: Response): Promise<Error> {
  const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
  if (response.status === 403 && body.code === 'PROJECT_NOT_SUPPORTED') {
    return new Error('Browser help only works with the official Sprint Command cloud project. Open cloud settings and use the official Project URL.');
  }
  const rawError = body.error || 'The hosted browser request failed.';
  return new Error(stripAnsiCodes(rawError).trim() || 'The hosted browser request failed.');
}

function downloadFilename(disposition: string | null, fallback: string): string {
  let value = '';
  const encoded = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const quoted = disposition?.match(/filename\s*=\s*"([^"]*)"/i)?.[1];
  const plain = disposition?.match(/filename\s*=\s*([^;]+)/i)?.[1];
  try { value = encoded ? decodeURIComponent(encoded.trim()) : quoted ?? plain?.trim() ?? ''; }
  catch { value = quoted ?? plain?.trim() ?? ''; }
  // A response header is metadata, not a filesystem path.
  value = value.replaceAll('\\', '/').split('/').pop()?.replace(/[\u0000-\u001f\u007f]/g, '').trim() ?? '';
  return value && value !== '.' && value !== '..' ? value.slice(0, 180) : fallback;
}

async function readDownloadBody(response: Response, signal: AbortSignal): Promise<Blob> {
  const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim() || 'application/octet-stream';
  const reader = response.body?.getReader();
  if (!reader) return new Blob([], { type: contentType });
  const chunks: ArrayBuffer[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal.aborted) throw new Error('The browser download timed out. Try again.');
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BROWSER_DOWNLOAD_BYTES) {
        await reader.cancel();
        throw new Error('That browser download exceeds the 25 MB workspace limit.');
      }
      // Copy into an ordinary ArrayBuffer so BlobPart stays compatible with SharedArrayBuffer-aware TS libs.
      chunks.push(new Uint8Array(value).buffer as ArrayBuffer);
    }
  } catch (error) {
    try { await reader.cancel(); } catch { /* response is already closed */ }
    throw error;
  }
  return new Blob(chunks, { type: contentType });
}

export function browserServiceUrl(): string {
  const value = import.meta.env?.VITE_BROWSER_SERVICE_URL as string | undefined;
  return value?.trim().replace(/\/$/, '') ?? '';
}

export function browserSessionStorageKey(projectUrl: string, userId: string): string {
  // A user UUID is only unique inside its Supabase project. Keep sessions isolated
  // when the same person switches between cloud projects in one browser tab.
  return `${SESSION_KEY}${encodeURIComponent(projectUrl)}:${encodeURIComponent(userId)}`;
}

export function savedBrowserSessionId(projectUrl: string, userId: string): string | null {
  try { return sessionStorage.getItem(browserSessionStorageKey(projectUrl, userId)); } catch { return null; }
}

function saveSession(projectUrl: string, userId: string, sessionId: string | null) {
  try {
    if (sessionId) sessionStorage.setItem(browserSessionStorageKey(projectUrl, userId), sessionId);
    else sessionStorage.removeItem(browserSessionStorageKey(projectUrl, userId));
  } catch { /* a new session can still be used until this tab closes */ }
  window.dispatchEvent(new Event(SESSION_EVENT));
}

export function onBrowserSessionChange(listener: () => void): () => void {
  window.addEventListener(SESSION_EVENT, listener);
  return () => window.removeEventListener(SESSION_EVENT, listener);
}

export function onBrowserPageChange(listener: (sessionId: string, page: BrowserPageState) => void): () => void {
  const receive = (event: Event) => {
    const detail = (event as CustomEvent<{ sessionId: string; page: BrowserPageState }>).detail;
    if (detail?.sessionId && detail.page) listener(detail.sessionId, detail.page);
  };
  window.addEventListener(PAGE_EVENT, receive);
  return () => window.removeEventListener(PAGE_EVENT, receive);
}

const RETRY_DELAY_MS = 2000;

/** A waking or restarting service answers 502, 503, or 504 before it is ready. Only read-only requests retry on these. */
export function shouldRetryStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

async function request<T>(path: string, init?: RequestInit, options: { retry?: boolean; timeoutMs?: number } = {}): Promise<{ userId: string; projectUrl: string; result: T }> {
  const base = browserServiceUrl();
  if (!base) throw new Error('The hosted browser service is not configured for this web app yet.');
  const credential = await getBrowserServiceCredential();
  const send = () => fetchWithTimeout(`${base}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${credential.accessToken}`,
      'x-supabase-project': credential.projectUrl,
      'x-supabase-anon-key': credential.anonKey,
      ...init?.headers,
    },
    cache: 'no-store',
  }, options.timeoutMs ?? 25_000);
  // Only read-only requests are retried, so a retry can never repeat a click or a form submit.
  // The service can take a while to wake after it has been idle; one retry covers that.
  const unavailable = 'The hosted browser service did not respond. Try again in a moment.';
  let response: Response;
  try {
    response = await send();
    if (options.retry && shouldRetryStatus(response.status)) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      response = await send();
    }
  } catch {
    if (!options.retry) throw new Error(unavailable);
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    try {
      response = await send();
    } catch {
      throw new Error(unavailable);
    }
  }
  if (!response.ok) throw await browserResponseError(response);
  const body = await response.json().catch(() => ({})) as T;
  return { userId: credential.userId, projectUrl: credential.projectUrl, result: body };
}

export async function startBrowserSession(): Promise<BrowserSession> {
  const { userId, projectUrl, result } = await request<BrowserSession>('/api/browser/sessions', { method: 'POST', body: '{}' }, { timeoutMs: 60_000 });
  saveSession(projectUrl, userId, result.sessionId);
  return result;
}

export async function activeBrowserSessionId(): Promise<string | null> {
  const credential = await getBrowserServiceCredential();
  return savedBrowserSessionId(credential.projectUrl, credential.userId);
}

export async function resumeBrowserSession(sessionId: string): Promise<BrowserSession> {
  const { result } = await request<BrowserSession>(`/api/browser/sessions/${encodeURIComponent(sessionId)}`, undefined, { retry: true });
  return result;
}

/** The hosted browser session ended (time limit, restart, or stop). */
class BrowserSessionGoneError extends Error {}

export async function runBrowserAction(sessionId: string, action: BrowserAction): Promise<BrowserActionResult> {
  try {
    const readOnly = action.action === 'inspect' || action.action === 'screenshot';
    const { result } = await request<BrowserActionResult>(
      `/api/browser/sessions/${encodeURIComponent(sessionId)}/action`, { method: 'POST', body: JSON.stringify(action) },
      { retry: readOnly, timeoutMs: 30_000 },
    );
    return result;
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    if (/session not found|no longer active/i.test(raw)) throw new BrowserSessionGoneError(raw);
    throw new Error(summarizeBrowserError(raw, action.action));
  }
}

/** Start a new hosted session and open the last page again. Returns false if that fails. */
async function reopenBrowserAt(url: string): Promise<boolean> {
  try {
    const session = await startBrowserSession();
    const result = await runBrowserAction(session.sessionId, { action: 'navigate', url });
    const page = result.page ?? session.page;
    if (page) {
      lastPageUrl = page.url;
      window.dispatchEvent(new CustomEvent(PAGE_EVENT, { detail: { sessionId: session.sessionId, page } }));
    }
    return true;
  } catch {
    return false;
  }
}

function fileBase64(file: File): Promise<string> {
  return file.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const blockSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += blockSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + blockSize, bytes.length)));
    }
    return btoa(binary);
  });
}

export async function uploadWorkspaceFileToBrowser(sessionId: string, file: File, inputIndex: number): Promise<BrowserPageState> {
  if (file.size > MAX_BROWSER_UPLOAD_BYTES) {
    throw new Error('Browser uploads must be 25 MB or smaller.');
  }
  const base64 = await fileBase64(file);
  const { result } = await request<{ page: BrowserPageState }>(`/api/browser/sessions/${encodeURIComponent(sessionId)}/upload`, {
    method: 'POST', body: JSON.stringify({ name: file.name, mimeType: file.type, base64, inputIndex }),
  }, { timeoutMs: 60_000 });
  return result.page;
}

export async function listBrowserDownloads(sessionId: string): Promise<BrowserDownload[]> {
  const { result } = await request<{ downloads: BrowserDownload[] }>(
    `/api/browser/sessions/${encodeURIComponent(sessionId)}/downloads`,
  );
  return result.downloads;
}

export async function getBrowserDownload(sessionId: string, downloadId: string): Promise<File> {
  const encodedSession = encodeURIComponent(sessionId);
  const encodedDownload = encodeURIComponent(downloadId);
  const rawPath = `/api/browser/sessions/${encodedSession}/downloads/${encodedDownload}/content`;
  const base = browserServiceUrl();
  if (!base) throw new Error('The hosted browser service is not configured for this web app yet.');
  const credential = await getBrowserServiceCredential();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  let rawFile: File | null = null;
  let rawUnavailable = false;
  try {
    const response = await fetch(`${base}${rawPath}`, {
      headers: {
        authorization: `Bearer ${credential.accessToken}`,
        'x-supabase-project': credential.projectUrl,
        'x-supabase-anon-key': credential.anonKey,
        accept: 'application/octet-stream',
      },
      cache: 'no-store',
      signal: controller.signal,
    });
    // During rollout, older backend instances may not have the additive raw route.
    rawUnavailable = response.status === 404 || response.status === 405;
    if (rawUnavailable) await response.body?.cancel();
    if (!rawUnavailable) {
      if (!response.ok) throw await browserResponseError(response);
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > MAX_BROWSER_DOWNLOAD_BYTES) {
        await response.body?.cancel();
        throw new Error('That browser download exceeds the 25 MB workspace limit.');
      }
      const blob = await readDownloadBody(response, controller.signal);
      rawFile = new File([blob], downloadFilename(response.headers.get('content-disposition'), 'browser-download.zip'), {
        type: blob.type || 'application/octet-stream',
      });
    }
  } catch (error) {
    if (controller.signal.aborted) throw new Error('The browser download timed out. Try again.');
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (rawFile) return rawFile;

  // Legacy JSON/base64 fallback keeps the frontend compatible with older service instances.
  const { result } = await request<{ filename: string; mimeType: string; base64: string }>(
    `/api/browser/sessions/${encodedSession}/downloads/${encodedDownload}`,
    undefined,
    { timeoutMs: 60_000 },
  );
  const decoded = atob(result.base64);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
  if (bytes.byteLength > MAX_BROWSER_DOWNLOAD_BYTES) throw new Error('That browser download exceeds the 25 MB workspace limit.');
  return new File([bytes], result.filename, { type: result.mimeType || 'application/octet-stream' });
}

export async function runActiveBrowserAction(action: BrowserAction): Promise<BrowserActionResult> {
  const sessionId = await activeBrowserSessionId();
  if (!sessionId) throw new Error('Start a browser session in the workspace before asking Thiã to browse.');
  let page: BrowserPageState | undefined;
  try {
    if (WRITE_BROWSER_ACTIONS.has(action.action)) {
      const inspected = await runBrowserAction(sessionId, { action: 'inspect' });
      page = inspected.page;
      const origin = page ? browserOrigin(page.url) : null;
      if (!origin || !isBrowserSiteTrusted(origin)) {
        if (page) window.dispatchEvent(new CustomEvent(PAGE_EVENT, { detail: { sessionId, page } }));
        recordBrowserActivity({ sessionId, action: action.action, site: origin ?? '', result: 'needs-you' });
        return { needsHuman: true, reason: `Allow Thiã to use ordinary controls on ${origin ?? 'this site'} in the workspace before it can continue. Sensitive actions still require you.` };
      }
    }
    const result = await runBrowserAction(sessionId, action);
    if (result.needsApproval) return result;
    page = result.page ?? page;
    if (page) lastPageUrl = page.url;
    if (page) window.dispatchEvent(new CustomEvent(PAGE_EVENT, { detail: { sessionId, page } }));
    recordBrowserActivity({
      sessionId, action: action.action as BrowserActionName,
      site: page ? browserOrigin(page.url) ?? '' : '', result: result.needsHuman ? 'needs-you' : 'done',
    });
    return result;
  } catch (error) {
    recordBrowserActivity({
      sessionId, action: action.action as BrowserActionName,
      site: page ? browserOrigin(page.url) ?? '' : '', result: 'failed',
    });
    if (error instanceof BrowserSessionGoneError) {
      const url = lastPageUrl;
      if (!url) throw new Error('The browser session ended. Start the browser in the workspace again.');
      const reopened = await reopenBrowserAt(url);
      throw new Error(reopened
        ? `The browser session ended, so it was reopened at ${url}. Inspect the page again before clicking.`
        : 'The browser session ended and could not be reopened. Start the browser in the workspace again.');
    }
    throw error;
  }
}

export async function stopBrowserSession(sessionId: string): Promise<void> {
  const { userId, projectUrl } = await request<{ ok: true }>(`/api/browser/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  saveSession(projectUrl, userId, null);
}
