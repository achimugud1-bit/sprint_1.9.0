import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { browserUrl, requiresHumanControl } from './policy.mjs';

const sessions = new Map();
const lastSessionStart = new Map();
const MAX_BODY_BYTES = 16_000;
const MAX_TEXT_CHARS = 4_000;
const MAX_ELEMENTS = 80;
const MAX_PAGE_CHARS = 12_000;
const sessionsEndpoint = 'https://api.browserbase.com/v1/sessions';

function send(res, status, value, origin) {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  if (origin) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-headers'] = 'authorization,content-type,x-supabase-project,x-supabase-anon-key';
    headers['access-control-allow-methods'] = 'GET,POST,DELETE,OPTIONS';
    headers.vary = 'Origin';
  }
  res.writeHead(status, headers);
  res.end(status === 204 ? '' : JSON.stringify(value));
}

async function bodyJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw Object.assign(new Error('Request is too large.'), { status: 413 });
  }
  if (!body) return {};
  try { return JSON.parse(body); } catch { throw Object.assign(new Error('Request JSON is invalid.'), { status: 400 }); }
}

function projectOrigin(req) {
  let url;
  try { url = new URL(req.headers['x-supabase-project']); } catch { throw Object.assign(new Error('Sign in to cloud sync before opening the browser.'), { status: 401 }); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw Object.assign(new Error('The configured cloud project is not valid.'), { status: 401 });
  }
  return url.origin;
}

async function authenticate(req) {
  const origin = projectOrigin(req);
  const anonKey = req.headers['x-supabase-anon-key'];
  const authorization = req.headers.authorization;
  const token = authorization?.match(/^Bearer (.+)$/i)?.[1];
  if (typeof anonKey !== 'string' || !token || token.length > 8192) {
    throw Object.assign(new Error('Sign in to cloud sync before opening the browser.'), { status: 401 });
  }
  const response = await fetch(`${origin}/auth/v1/user`, {
    headers: { apikey: anonKey, authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Object.assign(new Error('Your cloud session could not be verified. Sign in again.'), { status: 401 });
  const user = await response.json();
  if (typeof user.id !== 'string' || !user.id) throw Object.assign(new Error('Your cloud session could not be verified.'), { status: 401 });
  return { userId: user.id, origin };
}

function allowedOrigin(origin) {
  const allow = (process.env.BROWSER_WORKSPACE_ORIGINS ?? '').split(',').map((item) => item.trim()).filter(Boolean);
  return origin && allow.includes(origin) ? origin : null;
}

async function browserPage(state) {
  const pages = state.context.pages();
  return pages.at(-1) ?? state.context.newPage();
}

async function inspectPage(page) {
  const elements = await page.locator('a,button,input,textarea,select,[role="button"],[contenteditable="true"]').evaluateAll((nodes, limit) => nodes.slice(0, limit).map((el, index) => {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const label = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.getAttribute('title') || el.getAttribute('name') || '';
    return {
      index, tag, type, label: String(label).trim().replace(/\s+/g, ' ').slice(0, 180),
      role: el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag),
      disabled: Boolean(el.disabled), href: tag === 'a' ? el.href : '', formId: Boolean(el.closest('form')),
    };
  }), MAX_ELEMENTS);
  const text = await page.locator('body').innerText({ timeout: 5000 }).catch(() => '');
  return { url: page.url(), title: await page.title().catch(() => ''), text: text.slice(0, MAX_PAGE_CHARS), elements };
}

async function createSession(userId) {
  const previousStart = lastSessionStart.get(userId) ?? 0;
  if (Date.now() - previousStart < 5000) throw Object.assign(new Error('Wait a few seconds before starting another browser session.'), { status: 429 });
  for (const [id, state] of sessions) if (state.userId === userId) await endSession(id, state);
  const created = await fetch(sessionsEndpoint, {
    method: 'POST',
    headers: { 'x-bb-api-key': process.env.BROWSERBASE_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({
      timeout: 1800,
      keepAlive: false,
      browserSettings: { viewport: { width: 1440, height: 900 }, blockAds: true },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!created.ok) throw new Error('Could not start the hosted browser. Check Browserbase service setup and usage limits.');
  const session = await created.json();
  if (!session.id || !session.connectUrl) throw new Error('The hosted browser returned an incomplete session.');
  lastSessionStart.set(userId, Date.now());
  let state;
  try {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.connectOverCDP(session.connectUrl, { timeout: 20_000 });
    const context = browser.contexts()[0];
    if (!context) throw new Error('The hosted browser is not ready yet.');
    state = { id: session.id, userId, browser, context };
    sessions.set(session.id, state);
    const [live, page] = await Promise.all([
      fetch(`${sessionsEndpoint}/${encodeURIComponent(session.id)}/debug`, {
        headers: { 'x-bb-api-key': process.env.BROWSERBASE_API_KEY }, signal: AbortSignal.timeout(8000),
      }).then(async (res) => {
        if (!res.ok) throw new Error('Could not get the live browser view.');
        return res.json();
      }),
      browserPage(state),
    ]);
    return { sessionId: session.id, liveViewUrl: live.debuggerFullscreenUrl, page: await inspectPage(page) };
  } catch (error) {
    if (state) await endSession(session.id, state);
    else await fetch(`${sessionsEndpoint}/${encodeURIComponent(session.id)}`, {
      method: 'DELETE', headers: { 'x-bb-api-key': process.env.BROWSERBASE_API_KEY },
    }).catch(() => {});
    if (error?.message?.includes('playwright-core')) throw new Error('Browser service dependency is missing. Redeploy browser-service dependencies.');
    throw error;
  }
}

async function endSession(id, state = sessions.get(id)) {
  if (!state) return;
  sessions.delete(id);
  try { await state.browser.close(); } catch { /* session may already have ended */ }
  await fetch(`${sessionsEndpoint}/${encodeURIComponent(id)}`, {
    method: 'DELETE', headers: { 'x-bb-api-key': process.env.BROWSERBASE_API_KEY }, signal: AbortSignal.timeout(8000),
  }).catch(() => {});
}

async function runAction(state, input) {
  const page = await browserPage(state);
  switch (input.action) {
    case 'inspect':
      return { page: await inspectPage(page) };
    case 'navigate': {
      const target = browserUrl(input.url);
      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      return { page: await inspectPage(page) };
    }
    case 'click': {
      if (!Number.isInteger(input.index) || input.index < 0 || input.index >= MAX_ELEMENTS) throw new Error('Choose a visible element from the latest browser inspection.');
      const current = await inspectPage(page);
      const target = current.elements[input.index];
      if (!target || target.disabled) throw new Error('That browser control is unavailable. Inspect the page again.');
      if (requiresHumanControl(target)) return { needsHuman: true, reason: 'This control may submit information or make a consequential change. Complete it yourself in the live browser, then ask Thiã to continue.' };
      if (target.tag === 'a' && target.href) browserUrl(target.href);
      await page.locator('a,button,input,textarea,select,[role="button"],[contenteditable="true"]').nth(input.index).click({ timeout: 8000 });
      return { page: await inspectPage(page) };
    }
    case 'type': {
      if (!Number.isInteger(input.index) || input.index < 0 || input.index >= MAX_ELEMENTS) throw new Error('Choose a visible text field from the latest browser inspection.');
      if (typeof input.text !== 'string' || input.text.length > MAX_TEXT_CHARS) throw new Error('Text is too long to enter.');
      const current = await inspectPage(page);
      const target = current.elements[input.index];
      if (!target || target.disabled || !['input', 'textarea'].includes(target.tag)
        || ['password', 'file', 'submit', 'button', 'hidden'].includes(target.type)) {
        return { needsHuman: true, reason: 'This field is not an ordinary text field. Enter sensitive details yourself in the live browser.' };
      }
      if (requiresHumanControl(target)) return { needsHuman: true, reason: 'This field may contain sensitive information. Enter it yourself in the live browser.' };
      await page.locator('a,button,input,textarea,select,[role="button"],[contenteditable="true"]').nth(input.index).fill(input.text, { timeout: 8000 });
      return { page: await inspectPage(page) };
    }
    default: throw new Error('Unknown browser action.');
  }
}

export function createBrowserService() {
  return createServer(async (req, res) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    const corsOrigin = allowedOrigin(origin);
    if (req.method === 'OPTIONS') return send(res, corsOrigin ? 204 : 403, {}, corsOrigin);
    if (req.url === '/health' && req.method === 'GET') return send(res, 200, { ok: true });
    if (!corsOrigin) return send(res, 403, { error: 'Origin not allowed.' });
    if (!process.env.BROWSERBASE_API_KEY) return send(res, 503, { error: 'Browser service is not configured.' }, corsOrigin);
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST' && url.pathname === '/api/browser/sessions') {
        const identity = await authenticate(req);
        const session = await createSession(identity.userId);
        return send(res, 201, session, corsOrigin);
      }
      const match = url.pathname.match(/^\/api\/browser\/sessions\/([a-zA-Z0-9_-]+)(?:\/(action))?$/);
      if (!match) return send(res, 404, { error: 'Not found.' }, corsOrigin);
      const identity = await authenticate(req);
      const id = match[1];
      const state = sessions.get(id);
      if (!state || state.userId !== identity.userId) return send(res, 404, { error: 'Browser session not found. Start a new one.' }, corsOrigin);
      if (req.method === 'GET' && !match[2]) {
        const [live, page] = await Promise.all([
          fetch(`${sessionsEndpoint}/${encodeURIComponent(id)}/debug`, {
            headers: { 'x-bb-api-key': process.env.BROWSERBASE_API_KEY }, signal: AbortSignal.timeout(8000),
          }).then(async (response) => {
            if (!response.ok) throw new Error('Could not get the live browser view.');
            return response.json();
          }),
          browserPage(state),
        ]);
        return send(res, 200, { sessionId: id, liveViewUrl: live.debuggerFullscreenUrl, page: await inspectPage(page) }, corsOrigin);
      }
      if (req.method === 'DELETE' && !match[2]) {
        await endSession(id, state);
        return send(res, 200, { ok: true }, corsOrigin);
      }
      if (req.method === 'POST' && match[2] === 'action') {
        const result = await runAction(state, await bodyJson(req));
        return send(res, 200, result, corsOrigin);
      }
      return send(res, 405, { error: 'Method not allowed.' }, corsOrigin);
    } catch (error) {
      const status = Number(error?.status) || 400;
      return send(res, status, { error: error instanceof Error ? error.message : 'Browser request failed.' }, corsOrigin);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8787);
  createBrowserService().listen(port, '0.0.0.0', () => console.log(`Browser workspace service listening on ${port}`));
}
