import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { fetchBrowserArchive } from './archive.mjs';
import { browserUrl, dismissalDecision, dismissRank, isDismissLabel } from './policy.mjs';
import { gateAction } from './approval-gate.mjs';
import { createApprovalStore, hashValue } from './approval-tokens.mjs';
import { formatPlaywrightError } from './errors.mjs';
import {
  ALLOWED_KEYS, MAX_ELEMENTS, VIEWPORT_FALLBACK, activeControl, checkKeyPress, focusMatchesLastClick, hasLineBreak, indexIsLastClick, lastClickInfo, rememberClickFocus, clampPoint, clampScroll, clampWait, clickButtonFor, describeTextMatch, pressClassified, tagInspectedControl, drawCursor, elementAtPoint, goBackSafely, pointClickDecision, removeCursor,
  matchControlText, scrollPage, inspectPageDetailed, activeDialogText, quickSnapshot, settlePage, describeChange, trackRequests, CONTROL_CHANGED, TYPE_EVENTS, guardedPress, releasePress,
  resolveTaggedOption, selectTagged, tagFocusedControl,
} from './controls.mjs';
import { decodeWorkspaceUpload, MAX_UPLOAD_BODY_BYTES } from './transfers.mjs';
import { createResearchProvider, ResearchError } from './research.mjs';
import { handleAiRoute } from './ai-slots.mjs';

const sessions = new Map();
// Pending approval tokens for consequential actions. Process-local, like sessions. Revoked when a session ends.
export const browserApprovals = createApprovalStore();
const lastSessionStart = new Map();
const lastSessionEnd = new Map();
const profileIds = new Map();
const SESSION_MINUTES = 20;
const PROFILE_SAVE_WAIT_MS = 6000;
const MAX_BODY_BYTES = 16_000;
const MAX_TEXT_CHARS = 4_000;
const hyperApi = 'https://api.hyperbrowser.ai';
const sessionEndpoint = `${hyperApi}/api/session`;
const profileEndpoint = `${hyperApi}/api/profile`;
const profilesEndpoint = `${hyperApi}/api/profiles`;

/** One saved browser profile per signed-in user. The name is derived from the user ID, so it survives restarts. */
export function profileNameFor(userId) {
  return `sprint-command-${createHash('sha256').update(userId).digest('hex').slice(0, 24)}`;
}

/** Session settings. Saved logins come from the profile; persistChanges writes them back when the session stops. */
export function sessionCreateBody(profileId) {
  return JSON.stringify({
    timeoutMinutes: SESSION_MINUTES,
    saveDownloads: true,
    viewOnlyLiveView: false,
    adblock: true,
    screen: { width: 1280, height: 800 },
    profile: { id: profileId, persistChanges: true },
  });
}

async function findOrCreateProfile(userId) {
  if (profileIds.has(userId)) return profileIds.get(userId);
  const name = profileNameFor(userId);
  // If the lookup fails we must not create a second profile: that would hide the saved logins.
  const listed = await fetch(`${profilesEndpoint}?name=${encodeURIComponent(name)}&limit=10`, {
    headers: hyperHeaders(), signal: AbortSignal.timeout(12_000),
  });
  if (!listed.ok) throw new Error('Could not load your saved browser logins. Try again shortly.');
  const found = (await listed.json().catch(() => ({}))).profiles?.find((profile) => profile.name === name);
  let id = found?.id;
  if (!id) {
    const created = await fetch(profileEndpoint, {
      method: 'POST', headers: hyperHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ name }), signal: AbortSignal.timeout(12_000),
    });
    if (!created.ok) throw new Error('Could not create saved browser logins. Check Hyperbrowser setup.');
    id = (await created.json()).id;
  }
  if (typeof id !== 'string' || !id) throw new Error('Saved browser logins returned an incomplete profile.');
  profileIds.set(userId, id);
  return id;
}

async function startHyperbrowserSession(profileId) {
  return fetch(sessionEndpoint, {
    method: 'POST',
    headers: hyperHeaders({ 'content-type': 'application/json' }),
    body: sessionCreateBody(profileId),
    signal: AbortSignal.timeout(20_000),
  });
}

/** Stop Hyperbrowser sessions left behind by a restart or sleep. Sessions this process still tracks are kept. */
async function stopOrphanSessions() {
  const listed = await fetch(`${hyperApi}/api/sessions?status=active&limit=50`, {
    headers: hyperHeaders(), signal: AbortSignal.timeout(12_000),
  }).catch(() => null);
  if (!listed?.ok) return;
  const body = await listed.json().catch(() => ({}));
  const tracked = new Set([...sessions.keys()]);
  await Promise.allSettled((body.sessions ?? [])
    .filter((item) => typeof item.id === 'string' && !tracked.has(item.id))
    .map((item) => fetch(`${sessionEndpoint}/${encodeURIComponent(item.id)}/stop`, {
      method: 'PUT', headers: hyperHeaders(), signal: AbortSignal.timeout(8000),
    })));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function hyperHeaders(extra = {}) {
  return { 'x-api-key': process.env.HYPERBROWSER_API_KEY, ...extra };
}

function send(res, status, value, origin) {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  if (origin) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-headers'] = 'authorization,content-type,x-supabase-project,x-supabase-anon-key';
    headers['access-control-allow-methods'] = 'GET,POST,PUT,DELETE,OPTIONS';
    headers.vary = 'Origin';
  }
  res.writeHead(status, headers);
  res.end(status === 204 ? '' : JSON.stringify(value));
}

async function bodyJson(req, maxBytes = MAX_BODY_BYTES) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body) > maxBytes) throw Object.assign(new Error('Request is too large.'), { status: 413 });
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

const MAX_LISTED_TABS = 10;

/**
 * Every open tab, read-only. The active tab is the last one, the same tab browserPage() acts on. A tab whose
 * title cannot be read is still listed, with accessible: false, and no title is invented for it.
 * Closed tabs are left out. Never creates a page.
 */
export async function tabsSnapshot(state) {
  const open = state.context.pages().filter((page) => !page.isClosed());
  const active = open.at(-1);
  const shown = new Set(open.slice(0, MAX_LISTED_TABS));
  if (active) shown.add(active);
  const tabs = [];
  for (const page of open) {
    if (!shown.has(page)) continue;
    let title = '';
    let accessible = true;
    try { title = String(await page.title()); } catch { accessible = false; }
    tabs.push({ index: open.indexOf(page), url: page.url(), title: title.slice(0, 200), active: page === active, accessible });
  }
  return { tabs, tabCount: open.length };
}

async function configureDownloads(state, page) {
  const cdp = await state.context.newCDPSession(page);
  try {
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: '/tmp/downloads', eventsEnabled: true });
  } finally { await cdp.detach().catch(() => {}); }
}

async function uploadWorkspaceFile(state, payload) {
  const file = decodeWorkspaceUpload(payload);
  const page = await browserPage(state);
  const fileInputs = await page.locator('input[type="file"]').count();
  if (file.inputIndex >= fileInputs) throw new Error('That file input is no longer on the page. Inspect the page and try again.');

  const form = new FormData();
  form.append('file', new Blob([file.bytes], { type: file.mimeType }), file.name);
  const response = await fetch(`${sessionEndpoint}/${encodeURIComponent(state.id)}/uploads`, {
    method: 'POST', headers: hyperHeaders(), body: form, signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error('The file could not be transferred to the hosted browser. Check Hyperbrowser upload limits and try again.');
  const uploaded = await response.json().catch(() => ({}));
  const remoteFilePath = typeof uploaded.filePath === 'string' ? uploaded.filePath : `/tmp/uploads/${file.name}`;

  const cdp = await state.context.newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument');
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'input[type="file"]' });
    const nodeId = nodeIds[file.inputIndex];
    if (!nodeId) throw new Error('The file input changed before the upload could be attached.');
    await cdp.send('DOM.setFileInputFiles', { files: [remoteFilePath], nodeId });
  } finally { await cdp.detach().catch(() => {}); }
  return { page: await viewPage(state, page), fileName: file.name };
}

async function listDownloads(sessionId) {
  const response = await fetch(`${sessionEndpoint}/${encodeURIComponent(sessionId)}/downloads-url`, {
    headers: hyperHeaders(), signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error('Could not check files downloaded in this browser session.');
  const result = await response.json();
  if (result.status !== 'completed' || typeof result.downloadsUrl !== 'string') {
    return { status: result.status ?? 'pending', downloads: [] };
  }
  return { status: 'completed', downloads: [{
    id: 'downloads-zip', filename: 'hyperbrowser-downloads.zip', mimeType: 'application/zip', size: 0, tooLarge: false,
  }] };
}

async function getDownload(sessionId, downloadId) {
  if (downloadId !== 'downloads-zip') throw Object.assign(new Error('That download is not part of this browser session.'), { status: 404 });
  const status = await fetch(`${sessionEndpoint}/${encodeURIComponent(sessionId)}/downloads-url`, {
    headers: hyperHeaders(), signal: AbortSignal.timeout(12_000),
  });
  if (!status.ok) throw new Error('Could not retrieve the downloaded archive.');
  const result = await status.json();
  if (result.status !== 'completed' || typeof result.downloadsUrl !== 'string') throw new Error('The download archive is not ready yet. Try again shortly.');
  // Streams with a hard 25 MB cap; throws (and returns no bytes) on refusal, interruption, or timeout.
  const bytes = await fetchBrowserArchive(result.downloadsUrl);
  return { filename: 'hyperbrowser-downloads.zip', mimeType: 'application/zip', base64: bytes.toString('base64') };
}

async function createSession(userId) {
  const running = [...sessions.values()].find((state) => state.userId === userId);
  if (running) {
    try {
      return { sessionId: running.id, liveViewUrl: running.liveViewUrl, page: await viewPage(running, await browserPage(running)) };
    } catch {
      await endSession(running.id, running);
    }
  }
  const previousStart = lastSessionStart.get(userId) ?? 0;
  if (Date.now() - previousStart < 5000) throw Object.assign(new Error('Wait a few seconds before starting another browser session.'), { status: 429 });
  const profileId = await findOrCreateProfile(userId);
  const sinceEnd = Date.now() - (lastSessionEnd.get(userId) ?? 0);
  if (sinceEnd < PROFILE_SAVE_WAIT_MS) await sleep(PROFILE_SAVE_WAIT_MS - sinceEnd);
  let created = await startHyperbrowserSession(profileId);
  if (!created.ok) {
    await stopOrphanSessions();
    created = await startHyperbrowserSession(profileId);
  }
  if (!created.ok) throw new Error('Could not start the hosted browser. Check Hyperbrowser service setup and usage limits.');
  const session = await created.json();
  if (!session.id || !session.wsEndpoint || !session.liveUrl) throw new Error('The hosted browser returned an incomplete session.');
  lastSessionStart.set(userId, Date.now());
  let state;
  try {
    const { chromium } = await import('playwright-core');
    const keepAliveUrl = `${session.wsEndpoint}${session.wsEndpoint.includes('?') ? '&' : '?'}keepAlive=true`;
    const browser = await chromium.connectOverCDP(keepAliveUrl, { timeout: 20_000 });
    const context = browser.contexts()[0];
    if (!context) throw new Error('The hosted browser is not ready yet.');
    state = { id: session.id, userId, browser, context, liveViewUrl: session.liveUrl };
    sessions.set(session.id, state);
    const page = await browserPage(state);
    await configureDownloads(state, page);
    return { sessionId: session.id, liveViewUrl: session.liveUrl, page: await viewPage(state, page) };
  } catch (error) {
    if (state) await endSession(session.id, state);
    else await fetch(`${sessionEndpoint}/${encodeURIComponent(session.id)}/stop`, {
      method: 'PUT', headers: hyperHeaders(),
    }).catch(() => {});
    if (error?.message?.includes('playwright-core')) throw new Error('Browser service dependency is missing. Redeploy browser-service dependencies.');
    throw error;
  }
}

export async function endSession(id, state = sessions.get(id)) {
  browserApprovals.revokeSession(id);
  if (!state) return;
  sessions.delete(id);
  lastSessionEnd.set(state.userId, Date.now());
  try { await state.browser.close(); } catch { /* session may already have ended */ }
  await fetch(`${sessionEndpoint}/${encodeURIComponent(id)}/stop`, {
    method: 'PUT', headers: hyperHeaders(), signal: AbortSignal.timeout(8000),
  }).catch(() => {});
}

// The fields of a control that must not change between the view the model was shown and the action.
const VIEW_FIELDS = ['tag', 'type', 'role', 'href', 'formId', 'disabled', 'label', 'pathHash'];

/** Inspects the page, records the controls the model is being shown, and returns the page state. */
async function viewPage(state, page) {
  const detailed = await inspectPageDetailed(page);
  if (state) { state.view = detailed.targets; state.viewUrl = detailed.state.url; }
  return detailed.state;
}

/**
 * An index names a control only as the model saw it. Refuses if no view was recorded for this session,
 * or if the control at that index is not the one the model was shown. Never moves to another index.
 */
function assertViewed(state, index, target) {
  const viewed = state?.view?.[index];
  if (!viewed) throw new Error('Inspect the page again before acting on this control.');
  if (!VIEW_FIELDS.every((key) => String(viewed[key] ?? '') === String(target?.[key] ?? ''))) throw new Error(CONTROL_CHANGED);
}

// The approval gate. Only a server-issued token that matches this exact target, action and value passes.
// input.approved and input.expectLabel are never read.
// Actions that can change what the person sees. Each one reports what changed and whether the page settled.
const OBSERVED_ACTIONS = new Set(['click', 'click_text', 'click_at', 'navigate', 'go_back', 'press_key', 'select_option', 'type']);

/**
 * Runs one action, then reports what it changed. The page is waited on until it settles (or the wait
 * limit passes), so a result never describes a page that is still loading. A result that is not settled
 * says so, and the caller must not treat it as finished.
 */
export async function runAction(state, input, approvals = browserApprovals) {
  const page = await browserPage(state);
  trackRequests(page);
  const observed = OBSERVED_ACTIONS.has(input?.action) ? await quickSnapshot(page).catch(() => null) : null;
  const result = await performAction(state, input, approvals, page);
  if (!observed || !result?.page) return result;
  const settled = await settlePage(page);
  const change = describeChange(observed, await quickSnapshot(page), settled);
  // The page may have changed while it settled, so the state returned to the model is read again.
  return { ...result, page: await viewPage(state, page), change };
}

async function performAction(state, input, approvals, page) {
  const needsHuman = (reason) => ({ needsHuman: true, reason });
  const hold = (action, target, text = '', options = {}) => gateAction({
    store: approvals, userId: state.userId, sessionId: state.id, action, target, text,
    approvalToken: input.approvalToken, ...options,
  });
  const indexOf = (value, message) => {
    if (!Number.isInteger(value) || value < 0 || value >= MAX_ELEMENTS) throw new Error(message);
    return value;
  };
  const finish = async (delayMs = 0) => {
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return { page: await viewPage(state, page) };
  };
  switch (input.action) {
    case 'inspect':
      return { page: await viewPage(state, page) };
    case 'screenshot': {
      // A screenshot lets Thiã click what it sees when the page's own controls are hard to target.
      const viewport = page.viewportSize() ?? VIEWPORT_FALLBACK;
      await removeCursor(page);
      const bytes = await page.screenshot({ type: 'jpeg', quality: 70, timeout: 15_000 });
      return {
        screenshot: { mime: 'image/jpeg', base64: bytes.toString('base64'), width: viewport.width, height: viewport.height },
        page: await viewPage(state, page),
      };
    }
    case 'click_at': {
      const viewport = page.viewportSize() ?? VIEWPORT_FALLBACK;
      const point = clampPoint(input.x, input.y, viewport);
      const button = clickButtonFor(input.button);
      const target = await elementAtPoint(page, point.x, point.y);
      if (target) {
        // A point on or around a password or file input is for the person, never for an approval.
        if (target.secretField) return needsHuman('This field may contain sensitive information. Enter it yourself in the live browser.');
        const decision = pointClickDecision(target);
        if (decision.human) {
          const held = hold('click_at', { ...target, x: point.x, y: point.y, button }); if (held) return held;
        } else if (!decision.allowed) {
          throw new Error(decision.reason);
        }
        if (target.href) browserUrl(target.href);
      }
      await drawCursor(page, point.x, point.y, button);
      await page.mouse.move(point.x, point.y, { steps: 8 });
      await page.mouse.click(point.x, point.y, { button: button === 'right' ? 'right' : 'left', clickCount: button === 'double' ? 2 : 1 });
      await rememberClickFocus(page, null, target?.label ?? '');
      return finish(450);
    }
    case 'navigate': {
      const target = browserUrl(input.url);
      let response;
      try {
        response = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      } catch (error) {
        throw new Error(formatPlaywrightError('navigate', error));
      }
      // The HTTP status is evidence the page loaded. An error status means the page is not what was asked for.
      return { ...(await finish()), httpStatus: response ? response.status() : null };
    }
    case 'click': {
      const id = indexOf(input.index, 'Choose a visible element from the latest browser inspection.');
      const current = await inspectPageDetailed(page);
      const target = current.targets[id];
      if (!target || target.disabled) throw new Error('That browser control is unavailable. Inspect the page again.');
      assertViewed(state, id, target);
      const held = hold('click', target); if (held) return held;
      // Tag the inspected element and confirm it is still that control. The press uses this tag, never the index.
      let pressed;
      try { pressed = await tagInspectedControl(page, id, target); } catch (error) { throw new Error(formatPlaywrightError('click', error)); }
      if (target.tag === 'a' && target.href) browserUrl(target.href);
      try { await pressClassified(page, pressed); } catch (error) { throw new Error(formatPlaywrightError('click', error)); }
      await rememberClickFocus(page, id, target.label);
      return finish();
    }
    case 'click_text': {
      const query = typeof input.text === 'string' ? input.text.trim().replace(/\s+/g, ' ') : '';
      if (!query || query.length > 200) throw new Error('Enter the visible text of the control to click.');
      const current = await inspectPageDetailed(page);
      const target = matchControlText(current.targets, query);
      if (target) {
        if (target.disabled) throw new Error('That browser control is unavailable. Inspect the page again.');
        assertViewed(state, target.index, target);
        const held = hold('click_text', target, query); if (held) return held;
        let pressed;
        try { pressed = await tagInspectedControl(page, target.index, target); } catch (error) { throw new Error(formatPlaywrightError('click', error)); }
        if (target.tag === 'a' && target.href) browserUrl(target.href);
        try { await pressClassified(page, pressed); } catch (error) { throw new Error(formatPlaywrightError('click', error)); }
        await rememberClickFocus(page, target.index, target.label);
        return finish(450);
      }
      // Not in the inspect list: look for the visible text itself (headings and card names on visual builders).
      const textTarget = await describeTextMatch(page, query);
      if (!textTarget) throw new Error(`No visible control says "${query}". Inspect the page again.`);
      if (textTarget.disabled) throw new Error('That browser control is unavailable. Inspect the page again.');
      const held = hold('click_text', textTarget, query); if (held) return held;
      if (textTarget.href) browserUrl(textTarget.href);
      // Press the element classified above, by the tag set at classification. The text is not searched again.
      try { await pressClassified(page, textTarget); } catch (error) { throw new Error(formatPlaywrightError('click', error)); }
      await rememberClickFocus(page, null, query);
      return finish(450);
    }
    case 'type': {
      const id = indexOf(input.index, 'Choose a visible text field from the latest browser inspection.');
      if (typeof input.text !== 'string' || input.text.length > MAX_TEXT_CHARS) throw new Error('Text is too long to enter.');
      const current = await inspectPageDetailed(page);
      const target = current.targets[id];
      const blockedTypes = ['password', 'file', 'submit', 'button', 'hidden', 'checkbox', 'radio', 'image', 'reset'];
      const fieldOk = target && !target.disabled && (
        (target.tag === 'input' && !blockedTypes.includes(target.type))
        || target.tag === 'textarea'
        || (target.editable && target.tag !== 'input' && target.tag !== 'textarea')
      );
      if (!fieldOk) {
        // Visual editors (like Carrd's text boxes) focus an editable element after a click.
        // Type into that focused element when it is an ordinary text entry.
        const focused = await activeControl(page);
        if (focused?.editable && !['password', 'file'].includes(focused.type)) {
          // Only the box the last click focused counts. Any other focused field is refused.
          const clicked = await lastClickInfo(page);
          if (!indexIsLastClick(clicked, id, target) || !(await focusMatchesLastClick(page))) {
            return needsHuman('Thiã could not tell which text box you clicked. Click the text box first, then ask Thiã to inspect the page again.');
          }
          // Tag the focused element and confirm it is the one that was focused just now.
          const pressed = await tagFocusedControl(page);
          if (!pressed || pressed.pathHash !== focused.pathHash || pressed.tag !== focused.tag) {
            await releasePress(page, pressed);
            throw new Error(CONTROL_CHANGED);
          }
          const held = hold('type', { ...focused, valueHash: hashValue(input.text) });
          if (held) { await releasePress(page, pressed); return held; }
          if (typeof input.text !== 'string' || input.text.length > MAX_TEXT_CHARS) throw new Error('Text is too long to enter.');
          // Typing a newline would press Enter, which can submit a form. Keep it on one line.
          if (hasLineBreak(input.text)) { await releasePress(page, pressed); throw new Error('Text for this box must be on one line.'); }
          try {
            await guardedPress(page, pressed, { events: TYPE_EVENTS, requireFocus: true, kind: 'type' }, () => page.keyboard.type(input.text, { delay: 15 }));
          } catch (error) { throw new Error(formatPlaywrightError('type', error)); }
          return finish();
        }
        return needsHuman('Thiã could not find an editable text box to type into. Click the text box first, then ask Thiã to inspect the page again.');
      }
      if (target.type === 'password' || target.type === 'file') return needsHuman('This field may contain sensitive information. Enter it yourself in the live browser.');
      assertViewed(state, id, target);
      const held = hold('type', { ...target, valueHash: hashValue(input.text) }); if (held) return held;
      let pressed;
      try { pressed = await tagInspectedControl(page, id, target); } catch (error) { throw new Error(formatPlaywrightError('type', error)); }
      try {
        await guardedPress(page, pressed, { events: TYPE_EVENTS, kind: 'type' }, (locator) => locator.fill(input.text, { timeout: 6000 }));
      } catch (error) { throw new Error(formatPlaywrightError('type', error)); }
      return finish();
    }
    case 'select_option': {
      const id = indexOf(input.index, 'Choose a dropdown from the latest browser inspection.');
      const option = typeof input.option === 'string' ? input.option.trim() : '';
      if (!option || option.length > 200) throw new Error('Choose the option to select.');
      const current = await inspectPageDetailed(page);
      const target = current.targets[id];
      if (!target || target.tag !== 'select' || target.disabled) throw new Error('Choose a dropdown from the latest browser inspection.');
      assertViewed(state, id, target);
      // Tag the dropdown the inspection listed, then resolve the requested option on that element.
      const pressed = await tagInspectedControl(page, id, target);
      const resolved = await resolveTaggedOption(page, pressed, option);
      if (!resolved) {
        await releasePress(page, pressed);
        throw new Error('That option is not in this dropdown. Inspect the page again to see its choices.');
      }
      // The approval binds the approved option's value and the whole option list, not just the text.
      const held = hold('select_option', { ...target, option, optionValue: resolved.value, optionSignature: hashValue(resolved.signature) }, option);
      if (held) { await releasePress(page, pressed); return held; }
      await selectTagged(page, pressed, { option, ...resolved });
      return finish();
    }
    case 'press_key': {
      const key = String(input.key ?? '');
      const check = checkKeyPress(key, await activeControl(page));
      if (!check.allowed) return check.human ? needsHuman(check.reason) : (() => { throw new Error(check.reason); })();
      await page.keyboard.press(key);
      return finish(250);
    }
    case 'scroll': {
      const { direction, amount } = clampScroll(input);
      await scrollPage(page, direction, amount);
      return finish(300);
    }
    case 'wait': {
      const ms = clampWait(input.ms === undefined ? undefined : Number(input.ms));
      return finish(ms);
    }
    case 'go_back': {
      await goBackSafely(page);
      return finish(300);
    }
    case 'dismiss_dialog': {
      // Recovery from an unexpected dialog, pop-up, or editor. It presses one of the dialog's own dismiss
      // buttons (Done, Close, Dismiss, Not now, No thanks, Got it, Skip) and nothing else. The approval gate
      // is not used here: a dismiss button that does not save or send is not a consequential control.
      const before = await inspectPageDetailed(page);
      const dialog = before.state.activeDialog;
      const refuse = async (reason, extra = {}) => ({ page: await viewPage(state, page), dismissal: { status: 'refused', reason, ...extra } });
      if (!dialog) return { page: await viewPage(state, page), dismissal: { status: 'none', reason: 'No dialog is open.' } };
      const dialogText = await activeDialogText(page);
      const candidates = before.targets.filter((t) => t.inDialog && t.label && isDismissLabel(t.label));
      if (!candidates.length) return refuse('The open dialog has no Done, Close, Dismiss, Not now, No thanks, Got it, or Skip button. Ask the user what to do with it.');
      const chosen = [...candidates].sort((a, b) => dismissRank(a.label) - dismissRank(b.label))[0];
      const decision = dismissalDecision(chosen, dialogText);
      if (!decision.dismiss) return refuse(decision.reason, { control: chosen.label });
      assertViewed(state, chosen.index, chosen);
      // While the button is pressed, any request that would send data is stopped. Only GET passes.
      const blocked = [];
      const block = (route) => {
        if (route.request().method() === 'GET') return route.continue();
        blocked.push(route.request().method());
        return route.abort();
      };
      await page.route('**/*', block);
      try {
        const pressed = await tagInspectedControl(page, chosen.index, chosen);
        await pressClassified(page, pressed);
        await rememberClickFocus(page, chosen.index, chosen.label);
        await new Promise((resolve) => setTimeout(resolve, 450));
      } catch (error) {
        throw new Error(formatPlaywrightError('click', error));
      } finally {
        await page.unroute('**/*', block).catch(() => {});
      }
      // Verified from the page, not from the click: the dialog must be gone or replaced.
      const after = await viewPage(state, page);
      return {
        page: after,
        dismissal: {
          status: after.activeDialog === dialog ? 'still-open' : 'closed',
          control: chosen.label,
          dialog,
          blockedRequests: blocked.length,
          urlChanged: after.url !== before.state.url,
        },
      };
    }
    default: throw new Error('Unknown browser action.');
  }
}

async function hyperbrowserRequest(path, init = {}) {
  return fetch(`${hyperApi}${path}`, {
    ...init,
    headers: hyperHeaders(init.headers ?? (init.method ? { 'content-type': 'application/json' } : {})),
  });
}

async function liveViewUrl(id) {
  const response = await hyperbrowserRequest(`/api/session/${encodeURIComponent(id)}?liveViewTtlSeconds=86400`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Could not get the live browser view.');
  const live = await response.json();
  if (live.status !== 'active' || typeof live.liveUrl !== 'string') {
    throw new Error('The browser session is no longer active. Stop it and start a new one.');
  }
  return live.liveUrl;
}

async function researchRoute(req, res, corsOrigin, research) {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    // Every research route needs the same signed-in session as the browser routes, so search cannot be used anonymously.
    if (req.method === 'GET' && path === '/api/research/status') {
      await authenticate(req);
      return send(res, 200, { available: research.available, provider: research.provider }, corsOrigin);
    }
    if (req.method === 'POST' && path === '/api/research/search') {
      await authenticate(req);
      const body = await bodyJson(req);
      return send(res, 200, { results: await research.search(body?.query) }, corsOrigin);
    }
    if (req.method === 'POST' && path === '/api/research/read') {
      await authenticate(req);
      const body = await bodyJson(req);
      return send(res, 200, { sources: await research.read(body?.urls) }, corsOrigin);
    }
    return send(res, 404, { error: 'Not found.' }, corsOrigin);
  } catch (error) {
    const status = error instanceof ResearchError ? error.status : Number(error?.status) || 400;
    const code = error instanceof ResearchError ? error.code : 'request_failed';
    return send(res, status, { error: error instanceof Error ? error.message : 'Research request failed.', code }, corsOrigin);
  }
}

export function createBrowserService({ research = createResearchProvider({ apiKey: process.env.TAVILY_API_KEY }) } = {}) {
  return createServer(async (req, res) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    const corsOrigin = allowedOrigin(origin);
    if (req.method === 'OPTIONS') return send(res, corsOrigin ? 204 : 403, {}, corsOrigin);
    if (req.url === '/health' && req.method === 'GET') return send(res, 200, { ok: true });
    if (!corsOrigin) return send(res, 403, { error: 'Origin not allowed.' }, corsOrigin);
    // Saved AI keys need the signed-in user only, not the hosted browser, so this route is served before the browser check.
    if (req.url?.split('?')[0].startsWith('/api/ai/')) return handleAiRoute(req, res, corsOrigin, { authenticate, send });
    // Research has its own provider key, so it is served even when the hosted browser is not configured.
    if (req.url?.split('?')[0].startsWith('/api/research/')) return researchRoute(req, res, corsOrigin, research);
    if (!process.env.HYPERBROWSER_API_KEY) return send(res, 503, { error: 'Browser service is not configured.' }, corsOrigin);
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST' && url.pathname === '/api/browser/sessions') {
        const identity = await authenticate(req);
        const session = await createSession(identity.userId);
        return send(res, 201, session, corsOrigin);
      }
      const uploadMatch = url.pathname.match(/^\/api\/browser\/sessions\/([a-zA-Z0-9_-]+)\/upload$/);
      if (req.method === 'POST' && uploadMatch) {
        const identity = await authenticate(req);
        const state = sessions.get(uploadMatch[1]);
        if (!state || state.userId !== identity.userId) return send(res, 404, { error: 'Browser session not found.' }, corsOrigin);
        const uploaded = await uploadWorkspaceFile(state, await bodyJson(req, MAX_UPLOAD_BODY_BYTES));
        return send(res, 200, uploaded, corsOrigin);
      }
      const downloadsMatch = url.pathname.match(/^\/api\/browser\/sessions\/([a-zA-Z0-9_-]+)\/downloads(?:\/([a-zA-Z0-9_-]+))?$/);
      if (req.method === 'GET' && downloadsMatch) {
        const identity = await authenticate(req);
        const state = sessions.get(downloadsMatch[1]);
        if (!state || state.userId !== identity.userId) return send(res, 404, { error: 'Browser session not found.' }, corsOrigin);
        if (!downloadsMatch[2]) return send(res, 200, await listDownloads(state.id), corsOrigin);
        return send(res, 200, await getDownload(state.id, downloadsMatch[2]), corsOrigin);
      }
      const match = url.pathname.match(/^\/api\/browser\/sessions\/([a-zA-Z0-9_-]+)(?:\/(action))?$/);
      if (!match) return send(res, 404, { error: 'Not found.' }, corsOrigin);
      const identity = await authenticate(req);
      const id = match[1];
      const state = sessions.get(id);
      if (!state || state.userId !== identity.userId) return send(res, 404, { error: 'Browser session not found. Start a new one.' }, corsOrigin);
      if (req.method === 'GET' && !match[2]) {
        // Read-only context for the app (on reload, or before a reply). It reports the page and every open tab,
        // but it does not record a new control view: a click still needs an inspection of the page the model sees.
        const liveUrl = await liveViewUrl(id);
        const page = await browserPage(state);
        const snap = await quickSnapshot(page);
        const tabs = await tabsSnapshot(state);
        // The controls from the last inspection, shown only while the page is still at that address. Nothing is re-tagged.
        const sameView = Boolean(state.view) && state.viewUrl === snap.url;
        const elements = sameView ? state.view.map(({ pathHash, ...rest }) => rest) : [];
        const pageState = { url: snap.url, title: snap.title, text: '', elements, activeDialog: snap.dialog ?? null };
        return send(res, 200, { sessionId: id, liveViewUrl: liveUrl, page: pageState, ...tabs }, corsOrigin);
      }
      if (req.method === 'DELETE' && !match[2]) {
        await endSession(id, state);
        return send(res, 200, { ok: true }, corsOrigin);
      }
      if (req.method === 'POST' && match[2] === 'action') {
        const started = Date.now();
        const result = await runAction(state, await bodyJson(req));
        console.log(`browser action ${Date.now() - started} ms`);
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
