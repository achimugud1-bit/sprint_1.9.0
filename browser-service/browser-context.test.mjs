// MOCKED tests: browser context awareness. The HTTP service is replaced by a fake fetch; no browser is started.
// Real-browser checks for the same read-only behaviour are in browser-context-real.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const mocks = {
  './supabase': 'export const getBrowserServiceCredential = async () => ({ userId: "user-1", projectUrl: "https://project.example.test", anonKey: "public-key", accessToken: "signed-in" });',
};
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: {
    contents: "export * from './src/lib/browserService'; export * from './src/lib/browserPreferences'; export { browserContextBlock } from './src/lib/browserContext';",
    resolveDir: root, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', write: false,
  define: { 'import.meta.env': JSON.stringify({ VITE_BROWSER_SERVICE_URL: 'https://browser.example.test' }) },
  plugins: [{ name: 'mock-supabase', setup(builder) {
    builder.onResolve({ filter: /^\.\/supabase$/ }, ({ path }) => ({ path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({ contents: mocks[path] }));
  } }],
});
const bundle = outputFiles[0].text;
// Each import is a fresh module instance (the comment makes the URL unique), so a fresh one stands for an app reload.
const load = () => import(`data:text/javascript;base64,${Buffer.from(`${bundle}\n//${Math.random()}`).toString('base64')}`);

const storage = new Map();
const store = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
globalThis.localStorage = store;
globalThis.sessionStorage = store;
globalThis.window = { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} };

const SESSION = 'session-1';
const SHOP = 'https://shop.example.test/cart';
let server = null; // what the fake service answers for the session
let calls = [];

globalThis.fetch = async (url, init = {}) => {
  const path = new URL(url).pathname;
  const method = init.method ?? 'GET';
  calls.push(`${method} ${path}`);
  if (!server) return Response.json({ error: 'Browser session not found.' }, { status: 404 });
  if (method === 'GET' && path === `/api/browser/sessions/${SESSION}`) {
    // An older service may not report tabs at all; omitTabs stands for that response.
    const tabInfo = server.omitTabs ? {} : { tabs: server.tabs ?? [], tabCount: server.tabCount ?? 1 };
    return Response.json({ sessionId: SESSION, liveViewUrl: 'https://live.example.test', page: server.page, ...tabInfo });
  }
  if (method === 'POST' && path === `/api/browser/sessions/${SESSION}/action`) {
    return Response.json({ page: server.page });
  }
  return Response.json({ error: 'unexpected' }, { status: 500 });
};

function reset(page = { url: SHOP, title: 'Cart', text: '', elements: [], activeDialog: null }, extra = {}) {
  storage.clear();
  storage.set('sc.browser.session:user-1', SESSION);
  server = { page, ...extra };
  calls = [];
}

test('existing session on the first request: the live page is read without a new session or a click', async () => {
  reset();
  const api = await load();
  const snap = await api.browserContextSnapshot(SESSION);
  assert.equal(snap.status, 'ok');
  assert.equal(snap.url, SHOP);
  const block = api.browserContextBlock({ snapshot: snap, origin: 'https://shop.example.test', trusted: false, checkpoint: null });
  assert.match(block, /Immediately available:/);
  assert.match(block, /Session: open and readable/);
  assert.ok(calls.every((call) => call.startsWith('GET ')), `only reads expected, got ${calls}`);
});

test('active page without a user-supplied URL: the reply knows the address it already has', async () => {
  reset({ url: 'https://jobs.example.test/drafts/42', title: 'Draft 42', text: '', elements: [], activeDialog: null });
  const api = await load();
  const snap = await api.browserContextSnapshot(SESSION);
  const block = api.browserContextBlock({ snapshot: snap, origin: 'https://jobs.example.test', trusted: false, checkpoint: null });
  assert.match(block, /Current page: Draft 42 at https:\/\/jobs\.example\.test\/drafts\/42/);
  assert.equal(api.lastBrowserPageUrl(), 'https://jobs.example.test/drafts/42');
});

test('context after app reload: the remembered address comes back from the live session on resume', async () => {
  reset();
  const fresh = await load(); // a reload starts with empty module state
  assert.equal(fresh.lastBrowserPageUrl(), null);
  const resumed = await fresh.resumeBrowserSession(SESSION);
  assert.equal(resumed.page.url, SHOP);
  assert.equal(fresh.lastBrowserPageUrl(), SHOP);
});

test('context after conversation continuation: a later reply reads the session and restores the address', async () => {
  reset();
  const fresh = await load();
  assert.equal(fresh.lastBrowserPageUrl(), null, 'a new reply starts without a remembered address');
  const snap = await fresh.browserContextSnapshot(SESSION);
  assert.equal(snap.status, 'ok');
  assert.equal(fresh.lastBrowserPageUrl(), SHOP);
});

test('no session: the context says none is open and names no address', async () => {
  reset();
  storage.clear();
  const api = await load();
  const block = api.browserContextBlock({ snapshot: null, origin: null, trusted: false, checkpoint: null });
  assert.match(block, /Session: none is open/);
  assert.doesNotMatch(block, /https?:\/\//);
});

test('inaccessible or unsupported tab: the tab is listed as unreadable, not given a made-up title', async () => {
  const tabs = [
    { index: 0, url: 'https://a.example.test/', title: '', active: false, accessible: false },
    { index: 1, url: SHOP, title: 'Cart', active: true, accessible: true },
  ];
  reset(undefined, { tabs, tabCount: 2 });
  const api = await load();
  const snap = await api.browserContextSnapshot(SESSION);
  const block = api.browserContextBlock({ snapshot: snap, origin: 'https://shop.example.test', trusted: true, checkpoint: null });
  assert.match(block, /Tabs: 2 open/);
  assert.match(block, /Tab 1: could not be read\./);
  assert.match(block, /Tab 2 \(active\): Cart at https:\/\/shop\.example\.test\/cart/);
  assert.equal(api.lastBrowserPageUrl(), SHOP, 'the active tab is still the address that is acted on');
});

test('stale or unavailable URL: an ended session clears the remembered address and says it cannot be read', async () => {
  reset();
  const api = await load();
  await api.resumeBrowserSession(SESSION);
  assert.equal(api.lastBrowserPageUrl(), SHOP);
  server = null; // the service has forgotten the session
  const snap = await api.browserContextSnapshot(SESSION);
  assert.equal(snap.status, 'unavailable');
  assert.equal(snap.reason, 'session_ended');
  assert.equal(api.lastBrowserPageUrl(), null, 'an old address is not kept as if it were current');
  const block = api.browserContextBlock({ snapshot: snap, origin: null, trusted: false, checkpoint: { url: SHOP, title: 'Cart', label: 'Opened cart' } });
  assert.match(block, /Session: not readable\. The hosted browser session has ended\./);
  assert.doesNotMatch(block, /shop\.example\.test/, 'the old address is not repeated as current');
});

test('a checkpoint on another page is labelled as not current, so it is checked before use', async () => {
  reset({ url: 'https://shop.example.test/checkout', title: 'Checkout', text: '', elements: [], activeDialog: null });
  const api = await load();
  const snap = await api.browserContextSnapshot(SESSION);
  const block = api.browserContextBlock({ snapshot: snap, origin: 'https://shop.example.test', trusted: true, checkpoint: { url: SHOP, title: 'Cart', label: 'Opened cart' } });
  assert.match(block, /Last verified checkpoint: Opened cart on Cart at https:\/\/shop\.example\.test\/cart \(not the current page; check before continuing from it\)\./);
});

test('site-trust validation after URL restoration: an untrusted restored site still needs approval before any click', async () => {
  reset();
  const api = await load();
  await api.resumeBrowserSession(SESSION); // restores the address after a reload
  calls = [];
  const result = await api.runActiveBrowserAction({ action: 'click', index: 0 });
  assert.equal(result.needsHuman, true);
  assert.match(result.reason, /shop\.example\.test/);
  assert.equal(calls.filter((call) => call.startsWith('POST')).length, 1, 'only the inspection ran; no click was sent');
});

test('no accidental permission escalation: restoring or reading the address never adds a trusted site', async () => {
  reset();
  const api = await load();
  await api.resumeBrowserSession(SESSION);
  await api.browserContextSnapshot(SESSION);
  assert.deepEqual(api.trustedBrowserOrigins(), [], 'restoring an address does not trust its site');
  const snap = await api.browserContextSnapshot(SESSION);
  const block = api.browserContextBlock({ snapshot: snap, origin: 'https://shop.example.test', trusted: api.isBrowserSiteTrusted(SHOP), checkpoint: null });
  assert.match(block, /Ordinary controls: not yet allowed on https:\/\/shop\.example\.test\. The user must allow it with the workspace shield before clicks or typing\./);
});

test('no false claims about inspection: the context lists controls as needing inspection and never states them', async () => {
  reset({ url: SHOP, title: 'Cart', text: 'Pay now', elements: [{ index: 0, label: 'Pay now' }], activeDialog: 'Confirm' });
  const api = await load();
  const snap = await api.browserContextSnapshot(SESSION);
  const block = api.browserContextBlock({ snapshot: snap, origin: 'https://shop.example.test', trusted: true, checkpoint: null });
  assert.match(block, /Requires inspection \(not known yet;[^)]*\): control names and indexes, page text/);
  assert.doesNotMatch(block, /Pay now/, 'the control list is not handed over as if it were verified');
  assert.doesNotMatch(block, /data-sprint-id/);
  assert.match(block, /Visible dialog: "Confirm"\./);
});

test('tabs the service did not report are "not retrieved", never "no other tabs"', async () => {
  reset(undefined, { omitTabs: true });
  const api = await load();
  const snap = await api.browserContextSnapshot(SESSION);
  assert.equal(snap.status, 'ok');
  assert.equal(snap.tabsKnown, false);
  const block = api.browserContextBlock({ snapshot: snap, origin: 'https://shop.example.test', trusted: true, checkpoint: null });
  assert.match(block, /Tabs: not retrieved for this reply\. Do not say whether other tabs are open or not\./);
  assert.doesNotMatch(block, /Tabs: 1 open/);
});

test('a snapshot that reports tabs is confirmed, and the block states what was not confirmed', async () => {
  reset();
  const api = await load();
  const snap = await api.browserContextSnapshot(SESSION);
  assert.equal(snap.tabsKnown, true);
  const block = api.browserContextBlock({ snapshot: snap, origin: 'https://shop.example.test', trusted: true, checkpoint: null });
  assert.match(block, /Tabs: 1 open \(confirmed by the session snapshot\)\./);
  assert.match(block, /Not confirmed: whether the page has hidden, off-screen, or unlisted content\./);
});

