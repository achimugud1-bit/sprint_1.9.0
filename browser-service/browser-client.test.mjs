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
  stdin: { contents: `export * from './src/lib/browserService'; export * from './src/lib/browserPreferences';`, resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false,
  define: { 'import.meta.env': JSON.stringify({ VITE_BROWSER_SERVICE_URL: 'https://browser.example.test' }) },
  plugins: [{ name: 'mock-supabase', setup(builder) {
    builder.onResolve({ filter: /^\.\/supabase$/ }, ({ path }) => ({ path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({ contents: mocks[path] }));
  } }],
});
const api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const storage = new Map();
const calls = [];
const notifications = [];
const page = { url: 'https://example.test/work', title: 'Workspace', text: 'Upload a file', elements: [] };
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
globalThis.sessionStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
globalThis.window = { dispatchEvent: (event) => notifications.push(event.type) };
globalThis.fetch = async (_url, init) => {
  const action = JSON.parse(init.body).action;
  calls.push(action);
  return Response.json({ page });
};

storage.set(api.browserSessionStorageKey('https://project.example.test', 'user-1'), 'session-1');

test('browser session storage keys do not collide across Supabase projects or users', () => {
  const first = api.browserSessionStorageKey('https://project.example.test', 'user-1');
  assert.notEqual(first, api.browserSessionStorageKey('https://other.example.test', 'user-1'));
  assert.notEqual(first, api.browserSessionStorageKey('https://project.example.test', 'user-2'));
});

test('AI browser clicks wait for a persistent user-approved origin; navigation remains available', async () => {
  const blocked = await api.runActiveBrowserAction({ action: 'click', index: 0 });
  assert.equal(blocked.needsHuman, true);
  assert.match(blocked.reason, /example\.test/);
  assert.deepEqual(calls, ['inspect']);

  calls.length = 0;
  await api.setBrowserSiteTrusted('https://example.test/another/path', true);
  const allowed = await api.runActiveBrowserAction({ action: 'click', index: 0 });
  assert.ok(allowed.page);
  assert.deepEqual(calls, ['inspect', 'click']);
  assert.equal(api.isBrowserSiteTrusted('https://example.test/work'), true);
  assert.ok(api.browserActivity().some((entry) => entry.result === 'needs-you'));
  assert.ok(api.browserActivity().some((entry) => entry.result === 'done'));
});
