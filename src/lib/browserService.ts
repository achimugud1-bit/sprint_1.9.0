import { getBrowserServiceCredential } from './supabase';

export interface BrowserPageState {
  url: string;
  title: string;
  text: string;
  elements: { index: number; tag: string; type: string; label: string; role: string; disabled: boolean; href: string; formId: boolean }[];
}

export interface BrowserSession {
  sessionId: string;
  liveViewUrl: string;
  page: BrowserPageState;
}

export type BrowserAction =
  | { action: 'inspect' }
  | { action: 'navigate'; url: string }
  | { action: 'click'; index: number }
  | { action: 'type'; index: number; text: string };

const SESSION_EVENT = 'sc:browser-session';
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

async function request<T>(path: string, init?: RequestInit): Promise<{ userId: string; result: T }> {
  const base = browserServiceUrl();
  if (!base) throw new Error('The hosted browser service is not configured for this web app yet.');
  const credential = await getBrowserServiceCredential();
  const response = await fetch(`${base}${path}`, {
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
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || 'The hosted browser request failed.');
  return { userId: credential.userId, result: body };
}

export async function startBrowserSession(): Promise<BrowserSession> {
  const { userId, result } = await request<BrowserSession>('/api/browser/sessions', { method: 'POST', body: '{}' });
  saveSession(userId, result.sessionId);
  return result;
}

export async function activeBrowserSessionId(): Promise<string | null> {
  const credential = await getBrowserServiceCredential();
  return savedBrowserSessionId(credential.userId);
}

export async function resumeBrowserSession(sessionId: string): Promise<BrowserSession> {
  const { result } = await request<BrowserSession>(`/api/browser/sessions/${encodeURIComponent(sessionId)}`);
  return result;
}

export async function runBrowserAction(sessionId: string, action: BrowserAction): Promise<{ page?: BrowserPageState; needsHuman?: boolean; reason?: string }> {
  const { result } = await request<{ page?: BrowserPageState; needsHuman?: boolean; reason?: string }>(
    `/api/browser/sessions/${encodeURIComponent(sessionId)}/action`, { method: 'POST', body: JSON.stringify(action) },
  );
  return result;
}

export async function runActiveBrowserAction(action: BrowserAction): Promise<{ page?: BrowserPageState; needsHuman?: boolean; reason?: string }> {
  const sessionId = await activeBrowserSessionId();
  if (!sessionId) throw new Error('Start a browser session in the workspace before asking Thiã to browse.');
  const result = await runBrowserAction(sessionId, action);
  if (result.page) window.dispatchEvent(new CustomEvent(PAGE_EVENT, { detail: { sessionId, page: result.page } }));
  return result;
}

export async function stopBrowserSession(sessionId: string): Promise<void> {
  const { userId } = await request<{ ok: true }>(`/api/browser/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  saveSession(userId, null);
}
