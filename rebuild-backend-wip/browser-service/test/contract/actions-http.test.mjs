// Action route over HTTP: owner check precedes any browser operation; approval is server-side.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { createBrowserService } from '../../src/app/create-app.mjs';
import { loadConfig } from '../../src/config/index.mjs';
import { createMemoryRegistry, createFakeProvider, createActionPort } from '../helpers/fakes.mjs';

const PIN = 'https://abcdefgh.supabase.co';
const ORIGIN = 'https://app.example';
const TOKENS = { 'tok-a': 'user-a', 'tok-b': 'user-b' };
const supa = async (url, init) => {
  const token = init.headers.authorization.replace('Bearer ', '');
  return TOKENS[token] ? Response.json({ id: TOKENS[token] }) : new Response('{}', { status: 401 });
};
const submit = { tag: 'button', type: 'submit', label: 'Submit order', formId: true, disabled: false };

function call(port, { method = 'GET', path, token, body }) {
  return new Promise((resolve, reject) => {
    const headers = { origin: ORIGIN, 'x-supabase-project': PIN, 'x-supabase-anon-key': 'anon', authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

let server; let port; let browser;
before(async () => {
  const config = loadConfig({ BROWSER_SUPABASE_URL: PIN, HYPERBROWSER_API_KEY: 'k', BROWSER_WORKSPACE_ORIGINS: ORIGIN });
  browser = createActionPort({ elements: [submit] });
  server = createBrowserService({
    config, fetchImpl: supa, provider: createFakeProvider(), registry: createMemoryRegistry(), browser,
    logger: { info() {}, warn() {}, error() {} },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(() => new Promise((r) => server.close(r)));

test('user B cannot act on user A\'s session, and no browser operation runs', async () => {
  const started = await call(port, { method: 'POST', path: '/api/browser/sessions', token: 'tok-a' });
  const before = browser.ops.length;
  const r = await call(port, { method: 'POST', path: `/api/browser/sessions/${started.body.sessionId}/action`, token: 'tok-b', body: { action: 'click', index: 0 } });
  assert.equal(r.status, 404);
  assert.equal(r.body.code, 'SESSION_NOT_FOUND');
  assert.equal(browser.ops.length, before);
});

test('the owner gets a server-issued approval token for a submit control, then can approve it once', async () => {
  const started = await call(port, { method: 'POST', path: '/api/browser/sessions', token: 'tok-a' });
  const path = `/api/browser/sessions/${started.body.sessionId}/action`;
  const first = await call(port, { method: 'POST', path, token: 'tok-a', body: { action: 'click', index: 0, approved: true } });
  assert.equal(first.status, 200);
  assert.equal(first.body.needsApproval, true);
  assert.equal(typeof first.body.approvalToken, 'string');
  const approved = await call(port, { method: 'POST', path, token: 'tok-a', body: { action: 'click', index: 0, approvalToken: first.body.approvalToken } });
  assert.equal(approved.status, 200);
  assert.ok(approved.body.page);
  const replay = await call(port, { method: 'POST', path, token: 'tok-a', body: { action: 'click', index: 0, approvalToken: first.body.approvalToken } });
  assert.equal(replay.body.needsApproval, true);
});

test('a malformed action body is 400 INVALID_REQUEST, not an upstream error', async () => {
  const started = await call(port, { method: 'POST', path: '/api/browser/sessions', token: 'tok-a' });
  const r = await call(port, { method: 'POST', path: `/api/browser/sessions/${started.body.sessionId}/action`, token: 'tok-a', body: { action: 'eval' } });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'INVALID_REQUEST');
});
