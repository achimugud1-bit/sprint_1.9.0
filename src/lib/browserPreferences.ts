const TRUSTED_SITES_KEY = 'sc.ai.browser.trustedSites';
const ACTIVITY_KEY = 'sc.ai.browser.activity';
const ACTIVITY_EVENT = 'sc:browser-activity';
const MAX_ACTIVITY = 100;

export type BrowserActionName = 'inspect' | 'screenshot' | 'navigate' | 'click' | 'click_text' | 'click_at' | 'type' | 'press_key' | 'select_option' | 'scroll' | 'go_back' | 'wait' | 'dismiss_dialog' | 'upload' | 'download';
export interface BrowserActivity {
  id: string;
  at: number;
  sessionId: string;
  action: BrowserActionName;
  site: string;
  result: 'done' | 'needs-you' | 'failed';
}

export function browserOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) return null;
    return url.origin;
  } catch { return null; }
}

export function trustedBrowserOrigins(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(TRUSTED_SITES_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((value): value is string => typeof value === 'string')
      .map(browserOrigin).filter((value): value is string => value !== null))];
  } catch { return []; }
}

export function isBrowserSiteTrusted(value: string): boolean {
  const origin = browserOrigin(value);
  return Boolean(origin && trustedBrowserOrigins().includes(origin));
}

export function setBrowserSiteTrusted(value: string, trusted: boolean): string[] {
  const origin = browserOrigin(value);
  if (!origin) throw new Error('Trust applies to a valid website origin only.');
  const origins = new Set(trustedBrowserOrigins());
  if (trusted) origins.add(origin);
  else origins.delete(origin);
  const next = [...origins].sort();
  try { localStorage.setItem(TRUSTED_SITES_KEY, JSON.stringify(next)); }
  catch { throw new Error('Could not save this browser permission on this device.'); }
  return next;
}

export function browserActivity(): BrowserActivity[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ACTIVITY_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is BrowserActivity => Boolean(item && typeof item === 'object'
      && typeof item.id === 'string' && typeof item.at === 'number' && typeof item.sessionId === 'string'
      && typeof item.action === 'string' && typeof item.site === 'string'
      && ['done', 'needs-you', 'failed'].includes(item.result)))
      .slice(0, MAX_ACTIVITY);
  } catch { return []; }
}

export function recordBrowserActivity(activity: Omit<BrowserActivity, 'id' | 'at'>): BrowserActivity {
  const entry: BrowserActivity = { ...activity, id: crypto.randomUUID(), at: Date.now() };
  const next = [entry, ...browserActivity()].slice(0, MAX_ACTIVITY);
  try { localStorage.setItem(ACTIVITY_KEY, JSON.stringify(next)); } catch { /* activity history is best-effort */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(ACTIVITY_EVENT));
  return entry;
}

export function onBrowserActivity(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(ACTIVITY_EVENT, listener);
  return () => window.removeEventListener(ACTIVITY_EVENT, listener);
}
