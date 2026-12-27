import { ApiError } from '../../src/http/errors.mjs';

// Test doubles. The memory registry filters by owner the way the RLS policy does.
export function createMemoryRegistry() {
  const rows = [];
  const owner = (identity) => {
    if (!identity?.userId) throw new Error('identity required');
    return identity.userId;
  };
  const visible = (identity) => rows.filter((r) => r.user_id === owner(identity));
  return {
    rows,
    async register(identity, sessionId) {
      rows.push({ user_id: owner(identity), session_id: sessionId, status: 'active', created_at: Date.now() + rows.length });
    },
    async setStatus(identity, sessionId, status) {
      const row = visible(identity).find((r) => r.session_id === sessionId);
      if (!row) throw new Error('no owned row');
      row.status = status;
    },
    async listOwned(identity) {
      return visible(identity).filter((r) => ['active', 'stopping', 'cleanup_failed'].includes(r.status))
        .map((r) => ({ session_id: r.session_id, status: r.status }));
    },
    async getOwnedActive(identity, id) {
      return visible(identity).find((r) => r.session_id === id && r.status === 'active') ?? null;
    },
    async getOwnedStoppable(identity, id) {
      return visible(identity).find((r) => r.session_id === id && ['active', 'stopping', 'cleanup_failed'].includes(r.status)) ?? null;
    },
    async getOwnedAny(identity, id) {
      return visible(identity).find((r) => r.session_id === id) ?? null;
    },
  };
}

export function createFakeProvider({ failStop = false, failCreate = false, incomplete = false, timeoutOnCreate = false } = {}) {
  let n = 0;
  const api = {
    calls: [],
    live: new Set(),
    failStop,
    async findOrCreateProfile(userId) { api.calls.push(['profile', userId]); return `profile-${userId}`; },
    async createSession(profileId) {
      api.calls.push(['create', profileId]);
      if (timeoutOnCreate) throw new ApiError('UPSTREAM_TIMEOUT', 'timeout');
      if (failCreate) throw new ApiError('UPSTREAM_UNAVAILABLE', 'down');
      n += 1;
      const id = `prov-${n}`;
      api.live.add(id);
      return incomplete ? { id, wsEndpoint: null, liveUrl: null } : { id, wsEndpoint: `wss://fake/${id}`, liveUrl: `https://live/${id}` };
    },
    async getLiveUrl(id) { api.calls.push(['live', id]); return `https://live/${id}`; },
    downloads: { status: 'pending', downloadsUrl: null },
    uploadResult: { filePath: '/tmp/uploads/x' },
    uploadFail: false,
    async downloadsStatus(id) { api.calls.push(['downloads', id]); return { ...api.downloads }; },
    async uploadFile(id, file) {
      api.calls.push(['upload', id, file.name]);
      if (api.uploadFail) throw new ApiError('UPSTREAM_UNAVAILABLE', 'upload failed');
      return api.uploadResult.filePath;
    },
    async stopSession(id) {
      api.calls.push(['stop', id]);
      if (api.failStop) return false;
      api.live.delete(id);
      return true;
    },
  };
  return api;
}

export function createFakeBrowser({ failInspect = false, fileInputs = 0 } = {}) {
  const handles = [];
  const ops = []; // every browser-port call, for asserting that a refused request never reached the browser
  return {
    handles,
    ops,
    async connect({ sessionId }) { ops.push(['connect', sessionId]); const h = { sessionId, closed: false }; handles.push(h); return h; },
    async inspect(handle) {
      ops.push(['inspect']);
      if (failInspect) throw new Error('detached');
      return { url: 'https://example.com/', title: 'Example', text: '', elements: [] };
    },
    async fileInputCount() { ops.push(['fileInputCount']); return fileInputs; },
    async attachFile(handle, index, path) { ops.push(['attachFile', index, path]); },
    async close(handle) { ops.push(['close']); handle.closed = true; },
  };
}

/** Fake page port for action tests: records every operation, with scripted elements and targets. */
export function createActionPort({ elements = [], at = null, focused = null, textTarget = null, fileInputs = 0, focusedEditable = null, lastClickState = null, focusMatches = false, viewportSize = { width: 1280, height: 800 }, currentUrl = 'https://example.com/', performFails = false, goBackMoved = true } = {}) {
  const ops = [];
  let url = currentUrl;
  let inspections = 0;
  return {
    ops,
    async connect({ sessionId }) { return { sessionId, elements: [] }; },
    async close() {},
    async fileInputCount() { return fileInputs; },
    async attachFile(handle, index, path) { ops.push(['attachFile', index, path]); },
    async inspect(handle) {
      inspections += 1;
      handle.elements = elements;
      return { url: 'https://example.com/', title: 'Example', text: '', elements };
    },
    async elementAt(handle, x, y) { ops.push(['elementAt', x, y]); return typeof at === 'function' ? at(x, y) : at; },
    async focusedTarget() { return focused; },
    async activeControl() { return focusedEditable; },
    async lastClick() { return lastClickState; },
    async focusMatchesLastClick() { return focusMatches; },
    viewport() { return viewportSize; },
    url() { return url; },
    async findTextTarget(handle, text) { ops.push(['findText', text]); return textTarget; },
    async perform(handle, op, args) {
      ops.push([op, args]);
      if (performFails && op !== 'navigate_blank') throw new Error('raw playwright detail: selector #secret');
      if (op === 'screenshot') return { mime: 'image/jpeg', base64: 'AAAA', width: 1280, height: 800 };
      if (op === 'go_back') return { moved: goBackMoved };
      return null;
    },
    get inspections() { return inspections; },
  };
}

/**
 * Adapts a fetch-style test double to the downloader's fetcher interface, without the network policy.
 * Used by tests that exercise the transfer routes. Policy is tested separately with the real fetcher.
 */
export function fetcherFromFetch(fetchImpl) {
  return {
    async get(input, { headers = {}, signal } = {}) {
      const response = await fetchImpl(String(input), { headers, signal });
      const headerObject = Object.fromEntries([...response.headers].map(([k, v]) => [k.toLowerCase(), v]));
      const { Readable } = await import('node:stream');
      const body = response.body ? Readable.fromWeb(response.body) : Readable.from([]);
      return { status: response.status, headers: headerObject, body, finalUrl: String(input) };
    },
  };
}
