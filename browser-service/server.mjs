import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { browserUrl, gateFor, requiresHumanControl, sameControl } from './policy.mjs';
import { formatPlaywrightError } from './errors.mjs';
import {
  ALLOWED_KEYS, MAX_ELEMENTS, VIEWPORT_FALLBACK, activeControl, checkKeyPress, focusMatchesLastClick, hasLineBreak, indexIsLastClick, lastClickInfo, rememberClickFocus, clampPoint, clampScroll, clampWait, clickButtonFor, clickControl, clickTextMatch, describeTextMatch, drawCursor, elementAtPoint, goBackSafely, inspectPage, pointClickDecision, removeCursor,
  matchControlText, scrollPage, selectControlOption, typeIntoControl,
} from './controls.mjs';
import { decodeWorkspaceUpload, MAX_BROWSER_TRANSFER_BYTES, MAX_UPLOAD_BODY_BYTES } from './transfers.mjs';
import { registerSession, updateSessionStatus, listOwnedActiveSessions, getOwnedActiveSession, getOwnedSession } from './session-registry.mjs';
import { createUserStartGate } from './session-start-lock.mjs';
import { stopProviderSession } from './stop-session.mjs';
import { cleanupOwnedRecords, logBrowserActionDuration, pruneStaleMarkers, registerSessionSafely, resolveOwnedStop } from './session-lifecycle.mjs';
import { normalizeProjectUrl, pinnedSupabaseOrigin, SUPABASE_PIN_ENV } from './supabase-pin.mjs';

const sessions = new Map();
// A stop confirmed during a registry outage is reconciled before any later stop attempt.
const locallyStoppedSessions = new Map();
const lastSessionStart = new Map();
const lastSessionEnd = new Map();
const runUserStart = createUserStartGate();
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

/** Stop only this authenticated user's recorded sessions left by a service restart. */
async function stopOwnedOrphanSessions(identity, stoppedStore = locallyStoppedSessions) {
  const records = await listOwnedActiveSessions(identity);
  // Markers only matter while the registry still lists the session; prune the rest.
  pruneStaleMarkers({ userId: identity.userId, records, stoppedStore });
  return cleanupOwnedRecords({
    records,
    isLocallyTracked: (record) => sessions.get(record.session_id)?.userId === identity.userId,
    stopRecord: async (record) => {
      const id = record.session_id;
      const markerKey = `${identity.userId}:${id}`;
      // The provider stop was already confirmed earlier by this instance. Reconcile the
      // registry row only; never send a second provider stop for it.
      if (stoppedStore.has(markerKey)) {
        await updateSessionStatus(identity, id, 'stopped');
        stoppedStore.delete(markerKey);
        return true;
      }
      const result = await stopProviderSession({
        identity, sessionId: id, updateStatus: updateSessionStatus,
        stopProvider: async () => {
          const response = await fetch(`${sessionEndpoint}/${encodeURIComponent(id)}/stop`, {
            method: 'PUT', headers: hyperHeaders(), signal: AbortSignal.timeout(8000),
          });
          return response.ok;
        },
      });
      return result.stopped;
    },
  });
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
    headers['access-control-allow-methods'] = 'GET,POST,DELETE,OPTIONS';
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

// Only the pinned Supabase project may issue identities. Checked before any outbound request.
function projectOrigin(req) {
  const pinned = pinnedSupabaseOrigin();
  if (!pinned) {
    throw Object.assign(new Error(`Browser service is not configured. Set ${SUPABASE_PIN_ENV} to the Sprint Command project URL.`), { status: 503 });
  }
  const requested = req.headers['x-supabase-project'];
  const origin = typeof requested === 'string' ? normalizeProjectUrl(requested) : null;
  if (!origin) throw Object.assign(new Error('Sign in to cloud sync before opening the browser.'), { status: 401 });
  if (origin !== pinned) {
    throw Object.assign(new Error('This cloud project is not supported by the browser service. Use the official Sprint Command project.'), { status: 403, code: 'PROJECT_NOT_SUPPORTED' });
  }
  return pinned;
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
  return { userId: user.id, origin, anonKey, accessToken: token };
}

async function requireOwnedActiveSession(identity, id) {
  const record = await getOwnedActiveSession(identity, id);
  if (!record || record.user_id !== identity.userId || record.status !== 'active') {
    throw Object.assign(new Error('Browser session not found or no longer active.'), { status: 404 });
  }
  const state = sessions.get(id);
  if (!state || state.userId !== identity.userId) {
    throw Object.assign(new Error('Browser session is not connected to this service instance. Start a new one.'), { status: 404 });
  }
  return state;
}

function allowedOrigin(origin) {
  const allow = (process.env.BROWSER_WORKSPACE_ORIGINS ?? '').split(',').map((item) => item.trim()).filter(Boolean);
  return origin && allow.includes(origin) ? origin : null;
}

async function browserPage(state) {
  const pages = state.context.pages();
  return pages.at(-1) ?? state.context.newPage();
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
  return { page: await inspectPage(page), fileName: file.name };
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
  const archive = await fetch(result.downloadsUrl, { signal: AbortSignal.timeout(30_000) });
  if (!archive.ok) throw new Error('Could not download the browser archive.');
  const bytes = Buffer.from(await archive.arrayBuffer());
  if (bytes.length > MAX_BROWSER_TRANSFER_BYTES) throw new Error('The download archive exceeds the 25 MB workspace limit.');
  return { filename: 'hyperbrowser-downloads.zip', mimeType: 'application/zip', base64: bytes.toString('base64') };
}

async function stopNewlyCreatedSession(identity, sessionId) {
  const response = await fetch(`${sessionEndpoint}/${encodeURIComponent(sessionId)}/stop`, {
    method: 'PUT',
    headers: hyperHeaders(),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (response?.ok) {
    // Registration may have failed, so there may be no row to update.
    await updateSessionStatus(identity, sessionId, 'stopped').catch(() => {});
    return true;
  }
  return false;
}

// Stop a session that never became a usable local session (for example, the browser
// connection failed). Keeps a marker only if the provider stop is confirmed but the
// registry row could not be updated, so later cleanup reconciles it without stopping again.
async function stopUnusableSession(identity, sessionId, stoppedStore) {
  const result = await stopProviderSession({
    identity, sessionId, updateStatus: updateSessionStatus,
    stopProvider: async () => {
      const response = await fetch(`${sessionEndpoint}/${encodeURIComponent(sessionId)}/stop`, {
        method: 'PUT', headers: hyperHeaders(), signal: AbortSignal.timeout(8000),
      }).catch(() => null);
      return Boolean(response?.ok);
    },
  });
  if (result.stopped && !result.registryUpdated) stoppedStore.set(`${identity.userId}:${sessionId}`, true);
  return result;
}

async function createSessionInternal(identity, stoppedStore = locallyStoppedSessions) {
  const { userId } = identity;
  const running = [...sessions.values()].find((state) => state.userId === userId);
  if (running) {
    try {
      return {
        sessionId: running.id,
        liveViewUrl: running.liveViewUrl,
        page: await inspectPage(await browserPage(running)),
      };
    } catch {
      await endSession(running.id, running);
    }
  }

  const previousStart = lastSessionStart.get(userId) ?? 0;
  if (Date.now() - previousStart < 5000) {
    throw Object.assign(new Error('Wait a few seconds before starting another browser session.'), { status: 429 });
  }
  // Reserve the per-user start window before any asynchronous provider/database work.
  lastSessionStart.set(userId, Date.now());

  const profileId = await findOrCreateProfile(userId);
  const sinceEnd = Date.now() - (lastSessionEnd.get(userId) ?? 0);
  if (sinceEnd < PROFILE_SAVE_WAIT_MS) await sleep(PROFILE_SAVE_WAIT_MS - sinceEnd);

  // Retry cleanup for this user's durable orphan records on each start attempt.
  // Cleanup is best-effort and never blocks creation indefinitely.
  await stopOwnedOrphanSessions(identity, stoppedStore).catch(() => {});
  const created = await startHyperbrowserSession(profileId);
  if (!created.ok) throw new Error('Could not start the hosted browser. Check Hyperbrowser service setup and usage limits.');

  let session;
  try {
    session = await created.json();
  } catch {
    throw new Error('The hosted browser returned an invalid session response.');
  }

  if (typeof session.id !== 'string' || !session.id) {
    throw new Error('The hosted browser returned an invalid session ID.');
  }
  if (!session.wsEndpoint || !session.liveUrl) {
    await stopNewlyCreatedSession(identity, session.id);
    throw new Error('The hosted browser returned an incomplete session.');
  }

  // The session is not usable until its owner has been durably recorded.
  const registration = await registerSessionSafely({
    sessionId: session.id,
    register: (sessionId) => registerSession(identity, sessionId),
    stop: (sessionId) => stopNewlyCreatedSession(identity, sessionId),
  });
  if (!registration.registered) {
    throw new Error(
      registration.stopped
        ? 'The browser session could not be safely registered. The provider confirmed it was stopped; check cloud sync and try again.'
        : 'The browser session could not be registered, and the provider did not confirm that it stopped. It may still be active. Check your Hyperbrowser sessions before retrying.',
      { cause: registration.registrationError },
    );
  }

  let state;
  try {
    const { chromium } = await import('playwright-core');
    const keepAliveUrl = `${session.wsEndpoint}${session.wsEndpoint.includes('?') ? '&' : '?'}keepAlive=true`;
    const browser = await chromium.connectOverCDP(keepAliveUrl, { timeout: 20_000 });
    const context = browser.contexts()[0];
    if (!context) throw new Error('The hosted browser is not ready yet.');

    state = {
      id: session.id,
      userId,
      identity,
      browser,
      context,
      liveViewUrl: session.liveUrl,
    };
    sessions.set(session.id, state);

    const page = await browserPage(state);
    await configureDownloads(state, page);
    return {
      sessionId: session.id,
      liveViewUrl: session.liveUrl,
      page: await inspectPage(page),
    };
  } catch (error) {
    if (state) {
      await endSession(session.id, state).catch(() => {});
    } else {
      const stop = await stopUnusableSession(identity, session.id, stoppedStore);
      if (stop.stopped && !stop.registryUpdated) {
        throw new Error(
          'The browser connection failed. The provider confirmed the session was stopped, but its record could not be updated. It will be marked stopped when the registry is available again.',
          { cause: error },
        );
      }
    }
    if (error?.message?.includes('playwright-core')) {
      throw new Error('Browser service dependency is missing. Redeploy browser-service dependencies.');
    }
    throw error;
  }
}

async function endSession(id, state = sessions.get(id), sessionStore = sessions, stoppedStore = locallyStoppedSessions) {
  if (!state) return;

  sessionStore.delete(id);
  lastSessionEnd.set(state.userId, Date.now());
  const result = await stopProviderSession({
    identity: state.identity,
    sessionId: id,
    updateStatus: updateSessionStatus,
    closeLocal: async () => { try { await state.browser.close(); } catch { /* connection may already be closed */ } },
    stopProvider: async () => {
      const response = await fetch(`${sessionEndpoint}/${encodeURIComponent(id)}/stop`, {
        method: 'PUT', headers: hyperHeaders(), signal: AbortSignal.timeout(8000),
      });
      return response.ok;
    },
  });
  if (!result.stopped) {
    throw new Error('The browser could not confirm that the session stopped. It may still be running and has been marked for cleanup; retry the stop.');
  }
  // Keep a marker only when the registry row still needs reconciling.
  if (!result.registryUpdated) stoppedStore.set(`${state.userId}:${id}`, true);
  return result;
}

async function createSession(identity, stoppedStore = locallyStoppedSessions) {
  return runUserStart(identity.userId, () => createSessionInternal(identity, stoppedStore));
}

async function stopOwnedSession(identity, id, sessionStore = sessions, stoppedStore = locallyStoppedSessions) {
  const stoppedKey = `${identity.userId}:${id}`;

  // A previous stop may have succeeded while Supabase was unavailable. Reconcile
  // its stale row before considering another provider stop; never stop it twice.
  if (stoppedStore.has(stoppedKey)) {
    const record = await getOwnedSession(identity, id);
    if (record) await updateSessionStatus(identity, id, 'stopped');
    stoppedStore.delete(stoppedKey);
    return { ok: true, alreadyStopped: true };
  }

  // DELETE accepts active, stopping and cleanup_failed rows. During a registry
  // outage only a matching process-local owner is sufficient to stop.
  const { state, registryUnavailable } = await resolveOwnedStop({
    identity, sessionId: id, lookup: getOwnedSession, getLocal: (sessionId) => sessionStore.get(sessionId),
  });

  let stopped;
  let registryUpdated;
  if (state?.userId === identity.userId) {
    // endSession manages the marker itself.
    const result = await endSession(id, state, sessionStore, stoppedStore);
    stopped = result.stopped;
    registryUpdated = result.registryUpdated;
  } else {
    const result = await stopProviderSession({
      identity, sessionId: id, updateStatus: updateSessionStatus,
      stopProvider: async () => {
        const response = await fetch(`${sessionEndpoint}/${encodeURIComponent(id)}/stop`, {
          method: 'PUT', headers: hyperHeaders(), signal: AbortSignal.timeout(8000),
        });
        return response.ok;
      },
    });
    stopped = result.stopped;
    registryUpdated = result.registryUpdated;
    if (!stopped) {
      throw new Error('The provider could not confirm the stop. This session may still be running; retry the stop or check your Hyperbrowser sessions.');
    }
    if (!registryUpdated) stoppedStore.set(stoppedKey, true);
  }

  return !registryUpdated
    ? { ok: true, warning: 'The provider confirmed the stop, but the session record could not be updated. It will be marked stopped when the registry is available again.' }
    : { ok: true };
}

async function runAction(state, input) {
  const page = await browserPage(state);
  const needsHuman = (reason) => ({ needsHuman: true, reason });
  const indexOf = (value, message) => {
    if (!Number.isInteger(value) || value < 0 || value >= MAX_ELEMENTS) throw new Error(message);
    return value;
  };
  const finish = async (delayMs = 0) => {
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return { page: await inspectPage(page) };
  };
  switch (input.action) {
    case 'inspect':
      return { page: await inspectPage(page) };
    case 'screenshot': {
      // A screenshot lets Thiã click what it sees when the page's own controls are hard to target.
      const viewport = page.viewportSize() ?? VIEWPORT_FALLBACK;
      await removeCursor(page);
      const bytes = await page.screenshot({ type: 'jpeg', quality: 70, timeout: 15_000 });
      return {
        screenshot: { mime: 'image/jpeg', base64: bytes.toString('base64'), width: viewport.width, height: viewport.height },
        page: await inspectPage(page),
      };
    }
    case 'click_at': {
      const viewport = page.viewportSize() ?? VIEWPORT_FALLBACK;
      const point = clampPoint(input.x, input.y, viewport);
      const button = clickButtonFor(input.button);
      const target = await elementAtPoint(page, point.x, point.y);
      if (target) {
        const decision = pointClickDecision(target);
        if (decision.human && input.approved === true && input.expectLabel !== undefined && !sameControl(target.label || target.text || '', input.expectLabel)) {
          return { needsApproval: true, approvalLabel: (target.label || target.text || 'this spot').slice(0, 120), reason: 'The control changed after you approved it. Review it and approve again.' };
        }
        if (decision.human && input.approved !== true) {
          return { needsApproval: true, approvalLabel: (target.label || target.text || 'this spot').slice(0, 120), reason: 'Thiã wants to use a control that may make a consequential change.' };
        }
        if (!decision.allowed && !(decision.human && input.approved === true)) throw new Error(decision.reason);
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
      try {
        await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      } catch (error) {
        throw new Error(formatPlaywrightError('navigate', error));
      }
      return finish();
    }
    case 'click': {
      const id = indexOf(input.index, 'Choose a visible element from the latest browser inspection.');
      const current = await inspectPage(page);
      const target = current.elements[id];
      if (!target || target.disabled) throw new Error('That browser control is unavailable. Inspect the page again.');
      const gate = gateFor(target, '', input); if (gate) return gate;
      if (target.tag === 'a' && target.href) browserUrl(target.href);
      try { await clickControl(page, id); } catch (error) { throw new Error(formatPlaywrightError('click', error)); }
      await rememberClickFocus(page, id, target.label);
      return finish();
    }
    case 'click_text': {
      const query = typeof input.text === 'string' ? input.text.trim().replace(/\s+/g, ' ') : '';
      if (!query || query.length > 200) throw new Error('Enter the visible text of the control to click.');
      const current = await inspectPage(page);
      const target = matchControlText(current.elements, query);
      if (target) {
        if (target.disabled) throw new Error('That browser control is unavailable. Inspect the page again.');
        const gate = gateFor(target, query, input); if (gate) return gate;
        if (target.tag === 'a' && target.href) browserUrl(target.href);
        try { await clickControl(page, target.index); } catch (error) { throw new Error(formatPlaywrightError('click', error)); }
        await rememberClickFocus(page, target.index, target.label);
        return finish(450);
      }
      // Not in the inspect list: look for the visible text itself (headings and card names on visual builders).
      const textTarget = await describeTextMatch(page, query);
      if (!textTarget) throw new Error(`No visible control says "${query}". Inspect the page again.`);
      if (textTarget.disabled) throw new Error('That browser control is unavailable. Inspect the page again.');
      const gate = gateFor(textTarget, query, input); if (gate) return gate;
      if (textTarget.href) browserUrl(textTarget.href);
      try { await clickTextMatch(page, query); } catch (error) { throw new Error(formatPlaywrightError('click', error)); }
      await rememberClickFocus(page, null, query);
      return finish(450);
    }
    case 'type': {
      const id = indexOf(input.index, 'Choose a visible text field from the latest browser inspection.');
      if (typeof input.text !== 'string' || input.text.length > MAX_TEXT_CHARS) throw new Error('Text is too long to enter.');
      const current = await inspectPage(page);
      const target = current.elements[id];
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
          const gate = gateFor({ tag: focused.tag, type: focused.type, label: focused.label }, '', input);
          if (gate) return gate;
          if (typeof input.text !== 'string' || input.text.length > MAX_TEXT_CHARS) throw new Error('Text is too long to enter.');
          // Typing a newline would press Enter, which can submit a form. Keep it on one line.
          if (hasLineBreak(input.text)) throw new Error('Text for this box must be on one line.');
          await page.keyboard.type(input.text, { delay: 15 });
          return finish();
        }
        return needsHuman('Thiã could not find an editable text box to type into. Click the text box first, then ask Thiã to inspect the page again.');
      }
      if (target.type === 'password' || target.type === 'file') return needsHuman('This field may contain sensitive information. Enter it yourself in the live browser.');
      const gate = gateFor(target, '', input); if (gate) return gate;
      try { await typeIntoControl(page, id, input.text); } catch (error) { throw new Error(formatPlaywrightError('type', error)); }
      return finish();
    }
    case 'select_option': {
      const id = indexOf(input.index, 'Choose a dropdown from the latest browser inspection.');
      const option = typeof input.option === 'string' ? input.option.trim() : '';
      if (!option || option.length > 200) throw new Error('Choose the option to select.');
      const current = await inspectPage(page);
      const target = current.elements[id];
      if (!target || target.tag !== 'select' || target.disabled) throw new Error('Choose a dropdown from the latest browser inspection.');
      const gate = gateFor(target, option, input); if (gate) return gate;
      await selectControlOption(page, id, option);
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

export function createBrowserService({ sessionStore = sessions, stoppedStore = locallyStoppedSessions } = {}) {
  return createServer(async (req, res) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    const corsOrigin = allowedOrigin(origin);
    if (req.method === 'OPTIONS') return send(res, corsOrigin ? 204 : 403, {}, corsOrigin);
    if (req.url === '/health' && req.method === 'GET') return send(res, 200, { ok: true });
    if (!corsOrigin) return send(res, 403, { error: 'Origin not allowed.' }, corsOrigin);
    if (!process.env.HYPERBROWSER_API_KEY) return send(res, 503, { error: 'Browser service is not configured.' }, corsOrigin);
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST' && url.pathname === '/api/browser/sessions') {
        const identity = await authenticate(req);
        const session = await createSession(identity, stoppedStore);
        return send(res, 201, session, corsOrigin);
      }
      const uploadMatch = url.pathname.match(/^\/api\/browser\/sessions\/([a-zA-Z0-9_-]+)\/upload$/);
      if (req.method === 'POST' && uploadMatch) {
        const identity = await authenticate(req);
        const state = await requireOwnedActiveSession(identity, uploadMatch[1]);
        const uploaded = await uploadWorkspaceFile(state, await bodyJson(req, MAX_UPLOAD_BODY_BYTES));
        return send(res, 200, uploaded, corsOrigin);
      }
      const downloadsMatch = url.pathname.match(/^\/api\/browser\/sessions\/([a-zA-Z0-9_-]+)\/downloads(?:\/([a-zA-Z0-9_-]+))?$/);
      if (req.method === 'GET' && downloadsMatch) {
        const identity = await authenticate(req);
        const state = await requireOwnedActiveSession(identity, downloadsMatch[1]);
        if (!downloadsMatch[2]) return send(res, 200, await listDownloads(state.id), corsOrigin);
        return send(res, 200, await getDownload(state.id, downloadsMatch[2]), corsOrigin);
      }
      const match = url.pathname.match(/^\/api\/browser\/sessions\/([a-zA-Z0-9_-]+)(?:\/(action))?$/);
      if (!match) return send(res, 404, { error: 'Not found.' }, corsOrigin);
      const identity = await authenticate(req);
      const id = match[1];
      const state = req.method === 'DELETE' && !match[2]
        ? null
        : await requireOwnedActiveSession(identity, id);
      if (req.method === 'GET' && !match[2]) {
        const liveUrl = await liveViewUrl(id);
        return send(res, 200, { sessionId: id, liveViewUrl: liveUrl, page: await inspectPage(await browserPage(state)) }, corsOrigin);
      }
      if (req.method === 'DELETE' && !match[2]) {
        // Stop has a narrow in-memory fallback during registry outages and can retry
        // rows left in cleanup_failed after a previous provider failure.
        const stopped = await stopOwnedSession(identity, id, sessionStore, stoppedStore);
        return send(res, 200, stopped, corsOrigin);
      }
      if (req.method === 'POST' && match[2] === 'action') {
        const started = Date.now();
        const result = await runAction(state, await bodyJson(req));
        logBrowserActionDuration(console.log, Date.now() - started);
        return send(res, 200, result, corsOrigin);
      }
      return send(res, 405, { error: 'Method not allowed.' }, corsOrigin);
    } catch (error) {
      const status = Number(error?.status) || 400;
      // Only a fixed, documented code is passed through; other errors keep the plain { error } shape.
      const code = error?.code === 'PROJECT_NOT_SUPPORTED' ? { code: error.code } : {};
      return send(res, status, { error: error instanceof Error ? error.message : 'Browser request failed.', ...code }, corsOrigin);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8787);
  createBrowserService().listen(port, '0.0.0.0', () => console.log(`Browser workspace service listening on ${port}`));
}
