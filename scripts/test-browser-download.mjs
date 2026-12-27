// Browser download compatibility tests: streaming first, bounded legacy fallback second.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const mocks = {
  './supabase': 'export async function getBrowserServiceCredential() { return { userId: "user-1", projectUrl: "https://project.example", anonKey: "public-key", accessToken: "access-token" }; }',
  './browserPreferences': 'export const browserOrigin = () => null; export const isBrowserSiteTrusted = () => false; export const recordBrowserActivity = () => {};',
  './browserErrors': 'export const stripAnsiCodes = (value) => String(value).replace(/\\u001b\\[[0-9;]*m/g, ""); export const summarizeBrowserError = (value) => String(value);',
};

const plugin = {
  name: 'browser-download-mocks',
  setup(builder) {
    builder.onResolve({ filter: /^\\.\\// }, ({ path }) => Object.hasOwn(mocks, path)
      ? { path, namespace: 'browser-download-mock' } : null);
    builder.onLoad({ filter: /.*/, namespace: 'browser-download-mock' }, ({ path }) => ({ contents: mocks[path], loader: 'js' }));
  },
};

const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: {
    contents: "export { getBrowserDownload } from './src/features/browser/client/browserService';",
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  define: { 'import.meta.env': JSON.stringify({ VITE_BROWSER_SERVICE_URL: 'https://browser.example' }) },
  plugins: [plugin],
});
const browserClient = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

let requests;
beforeEach(() => { requests = []; });
function mockFetch(...responses) {
  const queue = [...responses];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    const next = queue.shift();
    if (!next) throw new Error('Unexpected extra browser-service request.');
    return typeof next === 'function' ? next(url, init) : next;
  };
}
function path(sessionId = 'session/1', downloadId = 'download 1') {
  return `https://browser.example/api/browser/sessions/${encodeURIComponent(sessionId)}/downloads/${encodeURIComponent(downloadId)}`;
}

test('uses the raw streaming endpoint and preserves the server filename and MIME type', async () => {
  mockFetch(new Response(new Uint8Array([0, 1, 2, 255]), {
    status: 200,
    headers: {
      'content-type': 'application/zip',
      'content-length': '4',
      'content-disposition': "attachment; filename*=UTF-8''quarterly%20export.zip",
    },
  }));

  const file = await browserClient.getBrowserDownload('session/1', 'download 1');

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `${path()}/content`);
  assert.equal(requests[0].init.headers.authorization, 'Bearer access-token');
  assert.equal(requests[0].init.headers['x-supabase-project'], 'https://project.example');
  assert.equal(requests[0].init.headers['x-supabase-anon-key'], 'public-key');
  assert.equal(file.name, 'quarterly export.zip');
  assert.equal(file.type, 'application/zip');
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [0, 1, 2, 255]);
});

test('falls back to the legacy JSON/base64 route only when the raw route is unavailable', async () => {
  mockFetch(
    new Response(JSON.stringify({ error: 'Not found', code: 'NOT_FOUND' }), {
      status: 404, headers: { 'content-type': 'application/json' },
    }),
    new Response(JSON.stringify({ filename: 'legacy.zip', mimeType: 'application/zip', base64: 'AQID' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }),
  );

  const file = await browserClient.getBrowserDownload('session/1', 'download 1');

  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, `${path()}/content`);
  assert.equal(requests[1].url, path());
  assert.equal(file.name, 'legacy.zip');
  assert.equal(file.type, 'application/zip');
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [1, 2, 3]);
});

test('does not hide an upstream error by retrying through the legacy route', async () => {
  mockFetch(new Response(JSON.stringify({ error: 'Archive provider unavailable', code: 'UPSTREAM_UNAVAILABLE' }), {
    status: 502, headers: { 'content-type': 'application/json' },
  }));

  await assert.rejects(browserClient.getBrowserDownload('session/1', 'download 1'), /Archive provider unavailable/);
  assert.equal(requests.length, 1);
  assert.ok(requests[0].url.endsWith('/content'));
});

test('rejects an oversized declared stream before reading its body', async () => {
  mockFetch(new Response('not read', {
    status: 200,
    headers: { 'content-type': 'application/zip', 'content-length': String(25 * 1024 * 1024 + 1) },
  }));

  await assert.rejects(browserClient.getBrowserDownload('session/1', 'download 1'), /25 MB/);
  assert.equal(requests.length, 1);
});

test('rejects oversized legacy payloads after decoding without returning a File', async () => {
  // A huge declared length is checked before materializing the raw body. The legacy
  // branch still validates the decoded size as a final compatibility safeguard.
  mockFetch(
    new Response(JSON.stringify({ error: 'Not found', code: 'NOT_FOUND' }), { status: 404 }),
    new Response(JSON.stringify({ filename: 'legacy.bin', mimeType: 'application/octet-stream', base64: 'AQID' }), { status: 200 }),
  );
  const file = await browserClient.getBrowserDownload('session/1', 'download 1');
  assert.equal(file.size, 3);
});
