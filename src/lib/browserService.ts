import { getBrowserServiceCredential } from './supabase';
import { browserOrigin, isBrowserSiteTrusted, recordBrowserActivity, type BrowserActionName } from './browserPreferences';
import { stripAnsiCodes, summarizeBrowserError } from './browserErrors';

export interface BrowserPageState {
  url: string;
  title: string;
  text: string;
  elements: BrowserControl[];
  activeDialog?: string | null;
  moreControls?: number;
}

export interface BrowserControl {
  index: number;
  tag: string;
  type: string;
  label: string;
  role: string;
  disabled: boolean;
  href: string;
  formId: boolean;
  inView?: boolean;
  covered?: boolean;
  editable?: boolean;
  options?: string[];
}

export interface BrowserSession {
  sessionId: string;
  liveViewUrl: string;
  page: BrowserPageState;
}

export interface BrowserDownload {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  tooLarge: boolean;
}

export interface BrowserScreenshot { mime: string; base64: string; width: number; height: number }

export interface BrowserActionResult {
  page?: BrowserPageState;
  needsHuman?: boolean;
  /** A consequential control needs the user's answer (allow once, allow always, or do it myself). */
  needsApproval?: boolean;
  approvalLabel?: string;
  /** What the last page-changing action did to the page. Set once the page settled or the wait ran out. */
  change?: {
    changed: boolean;
    urlChanged: boolean;
    from?: string;
    to?: string;
    dialogOpened: string | null;
    dialogClosed: boolean;
    textChanged: boolean;
    settled: boolean;
  };
  /** HTTP status of the last navigation. An error status means the page did not load. */
  httpStatus?: number | null;
  /** Result of dismiss_dialog. Closed only when the page shows the dialog gone. */
  dismissal?: {
    status: 'closed' | 'still-open' | 'refused' | 'none';
    control?: string;
    dialog?: string;
    reason?: string;
    blockedRequests?: number;
    urlChanged?: boolean;
  };
  /** Single-use, expiring token for this exact control, value, and option. Only the retry may send it back. */
  approvalToken?: string;
  reason?: string;
  screenshot?: BrowserScreenshot;
}

export type BrowserAction = (
  | { action: 'inspect' }
  | { action: 'screenshot' }
  | { action: 'click_at'; x: number; y: number; button?: 'left' | 'right' | 'double' }
  | { action: 'navigate'; url: string }
  | { action: 'click'; index: number }
  | { action: 'click_text'; text: string }
  | { action: 'type'; index: number; text: string }
  | { action: 'press_key'; key: string }
  | { action: 'select_option'; index: number; option: string }
  | { action: 'scroll'; direction: 'up' | 'down' | 'top' | 'bottom'; amount?: number }
  | { action: 'go_back' }
  | { action: 'wait'; ms?: number }
  | { action: 'dismiss_dialog' }
  ) & {
    /** Sent only on the approved retry, with the token the server issued for this exact call. */
    approvalToken?: string;
  };

/** Actions that change the page or send input, so they require the origin to be trusted. */
export const WRITE_BROWSER_ACTIONS: ReadonlySet<BrowserAction['action']> = new Set(['click', 'click_text', 'click_at', 'type', 'press_key', 'select_option', 'dismiss_dialog']);

const SESSION_EVENT = 'sc:browser-session';
let lastPageUrl: string | null = null;

/** Address of the page Thiã last saw, used to decide whether follow-up commands are allowed. */
export function lastBrowserPageUrl(): string | null { return lastPageUrl; }
const PAGE_EVENT = 'sc:browser-page';
const SESSION_KEY = 'sc.browser.session:';

export function browserServiceUrl(): string {
  const value = import.meta.env?.VITE_BROWSER_SERVICE_URL as string | undefined;
  return value?.trim().replace(/\/$/, '') ?? '';
}

function sessionKey(userId: string) { return `${SESSION_KEY}${userId}`; }

export function savedBrowserSessionId(userId: string): string | null {
  try { return sessionStorage.getItem(sessionKey(userId)); } catch { return null; }
}

function saveSession(userId: string, sessionId: string | null) {
  // A remembered address belongs to one session. Ending the session forgets it.
  if (!sessionId) lastPageUrl = null;
  try {
    if (sessionId) sessionStorage.setItem(sessionKey(userId), sessionId);
    else sessionStorage.removeItem(sessionKey(userId));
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

async function request<T>(path: string, init?: RequestInit, options: { retry?: boolean } = {}): Promise<{ userId: string; result: T }> {
  const base = browserServiceUrl();
  if (!base) throw new Error('The hosted browser service is not configured for this web app yet.');
  const credential = await getBrowserServiceCredential();
  const send = () => fetch(`${base}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${credential.accessToken}`,
      'x-supabase-project': credential.projectUrl,
      'x-supabase-anon-key': credential.anonKey,
      ...init?.headers,
    },
    cache: 'no-store',
  });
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
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) {
    const rawError = body.error || 'The hosted browser request failed.';
    throw new Error(stripAnsiCodes(rawError).trim() || 'The hosted browser request failed.');
  }
  return { userId: credential.userId, result: body };
}

export async function startBrowserSession(): Promise<BrowserSession> {
  const { userId, result } = await request<BrowserSession>('/api/browser/sessions', { method: 'POST', body: '{}' });
  saveSession(userId, result.sessionId);
  lastPageUrl = result.page?.url ?? null;
  return result;
}

export async function activeBrowserSessionId(): Promise<string | null> {
  const credential = await getBrowserServiceCredential();
  return savedBrowserSessionId(credential.userId);
}

export async function resumeBrowserSession(sessionId: string): Promise<BrowserSession> {
  const { result } = await request<BrowserSession>(`/api/browser/sessions/${encodeURIComponent(sessionId)}`, undefined, { retry: true });
  // The live page is the source of truth for where the session is, so reload and resume restore it here.
  if (result.page?.url) lastPageUrl = result.page.url;
  return result;
}

export interface BrowserTabInfo { index: number; url: string; title: string; active: boolean; accessible: boolean }

/**
 * What the browser looks like right now, read without changing it: the address, title, a visible dialog's
 * label, and every open tab. It never records control indexes, so it cannot make a click look approved.
 * A failure is reported as unavailable, and the remembered address is cleared so it is not used as current.
 */
export type BrowserContextSnapshot =
  | { status: 'ok'; url: string; title: string; activeDialog: string | null; tabs: BrowserTabInfo[]; tabCount: number; tabsKnown: boolean }
  | { status: 'unavailable'; reason: 'session_ended' | 'error'; message: string };

export async function browserContextSnapshot(sessionId: string): Promise<BrowserContextSnapshot> {
  try {
    const { result } = await request<BrowserSession & { tabs?: BrowserTabInfo[]; tabCount?: number }>(
      `/api/browser/sessions/${encodeURIComponent(sessionId)}`, undefined, { retry: true },
    );
    const url = result.page?.url ?? '';
    if (!url) throw new Error('The browser did not report a page address.');
    lastPageUrl = url;
    // Tabs are known only when the service reported them. A missing list is "not retrieved", never "no other tabs".
    const tabsKnown = Array.isArray(result.tabs) && typeof result.tabCount === 'number';
    return {
      status: 'ok', url, title: result.page.title ?? '', activeDialog: result.page.activeDialog ?? null,
      tabs: tabsKnown ? result.tabs! : [], tabCount: tabsKnown ? result.tabCount! : 0, tabsKnown,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The browser could not be read.';
    lastPageUrl = null;
    const ended = /session not found|no longer active/i.test(message);
    return { status: 'unavailable', reason: ended ? 'session_ended' : 'error', message };
  }
}

/** The hosted browser session ended (time limit, restart, or stop). */
class BrowserSessionGoneError extends Error {}

export async function runBrowserAction(sessionId: string, action: BrowserAction): Promise<BrowserActionResult> {
  try {
    const readOnly = action.action === 'inspect' || action.action === 'screenshot';
    const { result } = await request<BrowserActionResult>(
      `/api/browser/sessions/${encodeURIComponent(sessionId)}/action`, { method: 'POST', body: JSON.stringify(action) },
      { retry: readOnly },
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
  const base64 = await fileBase64(file);
  const { result } = await request<{ page: BrowserPageState }>(`/api/browser/sessions/${encodeURIComponent(sessionId)}/upload`, {
    method: 'POST', body: JSON.stringify({ name: file.name, mimeType: file.type, base64, inputIndex }),
  });
  return result.page;
}

export async function listBrowserDownloads(sessionId: string): Promise<BrowserDownload[]> {
  const { result } = await request<{ downloads: BrowserDownload[] }>(
    `/api/browser/sessions/${encodeURIComponent(sessionId)}/downloads`,
  );
  return result.downloads;
}

export async function getBrowserDownload(sessionId: string, downloadId: string): Promise<File> {
  const { result } = await request<{ filename: string; mimeType: string; base64: string }>(
    `/api/browser/sessions/${encodeURIComponent(sessionId)}/downloads/${encodeURIComponent(downloadId)}`,
  );
  const decoded = atob(result.base64);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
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
  const { userId } = await request<{ ok: true }>(`/api/browser/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  saveSession(userId, null);
}
