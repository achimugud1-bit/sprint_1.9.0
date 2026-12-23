import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createBrowserService } from './server.mjs';

const originalFetch = globalThis.fetch;
const originalOrigins = process.env.BROWSER_WORKSPACE_ORIGINS;
const originalKey = process.env.HYPERBROWSER_API_KEY;
const server = createBrowserService();
let base;

before(async () => {
  process.env.BROWSER_WORKSPACE_ORIGINS = 'https://app.example.test';
  delete process.env.HYPERBROWSER_API_KEY;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  globalThis.fetch = originalFetch;
  if (originalOrigins === undefined) delete process.env.BROWSER_WORKSPACE_ORIGINS;
  else process.env.BROWSER_WORKSPACE_ORIGINS = originalOrigins;
  if (originalKey === undefined) delete process.env.HYPERBROWSER_API_KEY;
  else process.env.HYPERBROWSER_API_KEY = originalKey;
  await new Promise((resolve) => server.close(resolve));
});

test('health is public but browser APIs enforce the configured app origin', async () => {
  const health = await fetch(`${base}/health`);
  assert.deepEqual(await health.json(), { ok: true });
  const denied = await fetch(`${base}/api/browser/sessions`, { method: 'POST', headers: { origin: 'https://attacker.example' } });
  assert.equal(denied.status, 403);
});

test('browser API refuses missing provider configuration and invalid Supabase sessions', async () => {
  const headers = { origin: 'https://app.example.test', 'content-type': 'application/json' };
  const missing = await fetch(`${base}/api/browser/sessions`, { method: 'POST', headers, body: '{}' });
  assert.equal(missing.status, 503);

  process.env.HYPERBROWSER_API_KEY = 'test-key';
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith('https://project.example.test/auth/v1/user')) {
      assert.equal(init.headers.authorization, 'Bearer invalid-token');
      return Response.json({ message: 'invalid token' }, { status: 401 });
    }
    return originalFetch(input, init);
  };
  const unauthorized = await fetch(`${base}/api/browser/sessions`, {
    method: 'POST',
    headers: { ...headers, authorization: 'Bearer invalid-token', 'x-supabase-project': 'https://project.example.test', 'x-supabase-anon-key': 'public-test-key' },
    body: '{}',
  });
  assert.equal(unauthorized.status, 401);
  assert.match((await unauthorized.json()).error, /Sign in again/);

  for (const [path, method] of [
    ['/api/browser/sessions/session-1/upload', 'POST'],
    ['/api/browser/sessions/session-1/downloads', 'GET'],
  ]) {
    const denied = await fetch(`${base}${path}`, {
      method,
      headers: { ...headers, authorization: 'Bearer invalid-token', 'x-supabase-project': 'https://project.example.test', 'x-supabase-anon-key': 'public-test-key' },
      ...(method === 'POST' ? { body: JSON.stringify({ name: 'file.txt', mimeType: 'text/plain', base64: '', inputIndex: 0 }) } : {}),
    });
    assert.equal(denied.status, 401);
  }
});
