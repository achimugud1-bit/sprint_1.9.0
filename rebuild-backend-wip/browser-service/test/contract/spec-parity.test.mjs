// Contract parity against spec/contracts/browser-api.md (SC-BROWSER-API-1, the copy of the canonical file at
// rebuild/v2-backend-arena commit 0caaac1). The tables below are typed by hand from the spec. They are NOT
// read from src/, so a change in the implementation cannot quietly change what this test expects.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrowserService } from '../../src/app/create-app.mjs';
import { loadConfig } from '../../src/config/index.mjs';
import { ERROR_CODES } from '../../src/http/errors.mjs';
import { createMemoryRegistry, createFakeProvider, createActionPort, fetcherFromFetch } from '../helpers/fakes.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SPEC = join(here, '..', '..', '..', 'spec', 'contracts', 'browser-api.md');

// ---- spec section 2: routes that must exist (method, path). Typed from the spec table.
const SPEC_ROUTES = [
  ['POST', '/api/browser/sessions'],
  ['GET', '/api/browser/sessions/{sessionId}'],
  ['DELETE', '/api/browser/sessions/{sessionId}'],
  ['POST', '/api/browser/sessions/{sessionId}/action'],
  ['POST', '/api/browser/sessions/{sessionId}/upload'],
  ['GET', '/api/browser/sessions/{sessionId}/downloads'],
  ['GET', '/api/browser/sessions/{sessionId}/downloads/{downloadId}'],
];
// Additive, not in the spec table: the raw streaming route (spec section 5) and liveness/readiness.
const ADDITIVE_ROUTES = [['GET', '/api/browser/sessions/{sessionId}/downloads/{downloadId}/content']];

// ---- spec section 4: code -> HTTP status(es) and retryable, typed from the recommended mapping table.
// retryable is only asserted where the spec states it (RATE_LIMITED, UPSTREAM_*, SERVICE_UNAVAILABLE).
const SPEC_CODES = {
  INVALID_REQUEST: { status: [400] },
  AUTH_REQUIRED: { status: [401] },
  ORIGIN_NOT_ALLOWED: { status: [403] },
  PROJECT_NOT_SUPPORTED: { status: [403] },
  SESSION_NOT_FOUND: { status: [404] },
  SESSION_STATE_CONFLICT: { status: [409] },
  TRANSFER_TOO_LARGE: { status: [413] },
  ACTION_BLOCKED: { status: [422] },
  ACTION_REQUIRES_APPROVAL: { status: [422] },
  RATE_LIMITED: { status: [429], retryable: true },
  UPSTREAM_UNAVAILABLE: { status: [502], retryable: true },
  UPSTREAM_TIMEOUT: { status: [504], retryable: true },
  SERVICE_MISCONFIGURED: { status: [503] },
  SERVICE_UNAVAILABLE: { status: [503], retryable: true },
};
// Codes the implementation adds beyond the spec table. Any new code must be added here deliberately.
const DOCUMENTED_EXTENSIONS = ['NOT_FOUND', 'METHOD_NOT_ALLOWED', 'INTERNAL_ERROR'];

const PIN = 'https://abcdefgh.supabase.co';
const ORIGIN = 'https://app.example';
const TOKENS = { 'tok-a': 'user-a', 'tok-b': 'user-b' };

test('the spec file is the one this suite was typed from (it exists and names the contract)', () => {
  const text = readFileSync(SPEC, 'utf8');
  assert.match(text, /Contract ID:\*\* SC-BROWSER-API-1/);
  for (const [method, path] of SPEC_ROUTES) {
    assert.ok(text.includes(`| ${method} | \`${path}\``), `${method} ${path} is in the spec route table`);
  }
});

test('every code in the spec mapping has the spec status and retryable flag in the implementation', () => {
  for (const [code, want] of Object.entries(SPEC_CODES)) {
    assert.ok(Object.hasOwn(ERROR_CODES, code), `${code} is implemented`);
    assert.ok(want.status.includes(ERROR_CODES[code].status), `${code} status ${ERROR_CODES[code].status} is one of ${want.status}`);
    if (want.retryable !== undefined) assert.equal(ERROR_CODES[code].retryable, want.retryable, `${code} retryable`);
  }
});

test('the implementation defines no codes beyond the spec table and the documented extensions', () => {
  const implemented = Object.keys(ERROR_CODES).sort();
  const expected = [...Object.keys(SPEC_CODES), ...DOCUMENTED_EXTENSIONS].sort();
  assert.deepEqual(implemented, expected);
});

test('the published error-code file matches the spec table (not just the implementation)', () => {
  const file = JSON.parse(readFileSync(join(here, '..', '..', 'contracts', 'error-codes.json'), 'utf8'));
  const published = Object.fromEntries(file.codes.map((c) => [c.code, c]));
  for (const [code, want] of Object.entries(SPEC_CODES)) {
    assert.ok(published[code], `${code} is published`);
    assert.ok(want.status.includes(published[code].status), `${code} published status`);
  }
});

// ---- live HTTP checks of the contract's observable behaviour
let server; let port; let provider; let authCalls; let registry;
const ALLOWED = ORIGIN;

async function authFetch(url, init = {}) {
  authCalls.push(String(url));
  const token = (init.headers?.authorization ?? '').replace('Bearer ', '');
  return TOKENS[token] ? Response.json({ id: TOKENS[token] }) : new Response('{}', { status: 401 });
}

function req(path, { method = 'GET', headers = {}, body, raw } = {}) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { origin: ALLOWED, 'x-supabase-project': PIN, 'x-supabase-anon-key': 'anon', authorization: 'Bearer tok-a', 'content-type': 'application/json', ...headers },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  }).then(async (r) => ({ status: r.status, headers: r.headers, body: await r.json().catch(() => null) }));
}

before(async () => {
  provider = createFakeProvider();
  authCalls = [];
  registry = createMemoryRegistry();
  const config = loadConfig({ BROWSER_SUPABASE_URL: PIN, HYPERBROWSER_API_KEY: 'k', BROWSER_WORKSPACE_ORIGINS: ALLOWED, BROWSER_RATE_START_COOLDOWN_MS: '60000', BROWSER_RATE_ACTIONS_PER_MINUTE: '3' });
  server = createBrowserService({
    config, fetchImpl: authFetch, provider, registry, browser: createActionPort({ fileInputs: 1 }),
    downloadFetcher: fetcherFromFetch(async () => new Response('x')), logger: { info() {}, warn() {}, error() {} },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(async () => { await new Promise((r) => server.close(r)); });

test('health: /health is liveness and answers without any auth, origin or project header', async () => {
  const r = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
});

test('readiness: /health/ready is 200 when configured', async () => {
  const r = await req('/health/ready');
  assert.equal(r.status, 200);
});

test('readiness: a misconfigured service answers /health/ready 503 but /health stays 200', async () => {
  const bad = createBrowserService({ config: loadConfig({}), logger: { info() {}, warn() {}, error() {} }, provider: createFakeProvider(), registry: createMemoryRegistry(), browser: createActionPort(), fetchImpl: authFetch });
  await new Promise((r) => bad.listen(0, '127.0.0.1', r));
  try {
    const p = bad.address().port;
    assert.equal((await fetch(`http://127.0.0.1:${p}/health`)).status, 200);
    const ready = await fetch(`http://127.0.0.1:${p}/health/ready`);
    assert.equal(ready.status, 503);
    assert.equal((await ready.json()).code, 'SERVICE_MISCONFIGURED');
  } finally { await new Promise((r) => bad.close(r)); }
});

test('an error body has the contract shape: error as a string, plus code, retryable (boolean) and requestId', async () => {
  const r = await req('/api/browser/sessions/abc/action', { method: 'POST', body: { action: 'inspect' }, headers: { authorization: 'Bearer wrong' } });
  assert.equal(typeof r.body.error, 'string');
  assert.equal(typeof r.body.code, 'string');
  assert.equal(typeof r.body.retryable, 'boolean');
  assert.equal(typeof r.body.requestId, 'string');
  assert.ok(r.headers.get('x-request-id'), 'the request id is also in the header');
});

test('a foreign Supabase project is 403 PROJECT_NOT_SUPPORTED, decided before any auth or provider call', async () => {
  const before = authCalls.length;
  const providerBefore = provider.calls.length;
  const r = await req('/api/browser/sessions', { method: 'POST', headers: { 'x-supabase-project': 'https://other.supabase.co' } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'PROJECT_NOT_SUPPORTED');
  assert.equal(authCalls.length, before, 'no auth call');
  assert.equal(provider.calls.length, providerBefore, 'no provider call');
});

test('a disallowed origin is 403 ORIGIN_NOT_ALLOWED, distinct from a project mismatch', async () => {
  const r = await req('/api/browser/sessions', { method: 'POST', headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'ORIGIN_NOT_ALLOWED');
  assert.notEqual(r.body.code, 'PROJECT_NOT_SUPPORTED');
});

test('a missing or malformed project header is 401 AUTH_REQUIRED', async () => {
  const missing = await req('/api/browser/sessions', { method: 'POST', headers: { 'x-supabase-project': '' } });
  assert.equal(missing.status, 401);
  assert.equal(missing.body.code, 'AUTH_REQUIRED');
  const malformed = await req('/api/browser/sessions', { method: 'POST', headers: { 'x-supabase-project': 'not a url' } });
  assert.equal(malformed.status, 401);
  assert.equal(malformed.body.code, 'AUTH_REQUIRED');
});

test('a missing session and another user\'s session give the same 404 SESSION_NOT_FOUND shape (no disclosure)', async () => {
  const started = await req('/api/browser/sessions', { method: 'POST' });
  const id = started.body.sessionId;
  const missing = await req('/api/browser/sessions/does-not-exist');
  const foreign = await req(`/api/browser/sessions/${id}`, { headers: { authorization: 'Bearer tok-b' } });
  assert.equal(missing.status, 404);
  assert.equal(foreign.status, 404);
  assert.equal(missing.body.code, 'SESSION_NOT_FOUND');
  assert.equal(foreign.body.code, 'SESSION_NOT_FOUND');
  assert.deepEqual(Object.keys(missing.body).sort(), Object.keys(foreign.body).sort());
  assert.equal(foreign.body.error, missing.body.error);
});

test('a session stuck in cleanup_failed is 409 SESSION_STATE_CONFLICT on resume, not a permanent 404', async () => {
  const started = await req('/api/browser/sessions', { method: 'POST', headers: { authorization: 'Bearer tok-b' } });
  const id = started.body.sessionId;
  registry.rows.find((r) => r.session_id === id).status = 'cleanup_failed';
  const r = await req(`/api/browser/sessions/${id}`, { headers: { authorization: 'Bearer tok-b' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'SESSION_STATE_CONFLICT');
  assert.equal(r.body.retryable, false);
});

test('a raw approved:true field never bypasses approval: a consequential click is refused without a server token', async () => {
  const submit = { tag: 'button', type: 'submit', label: 'Submit order', formId: true, disabled: false, index: 0, href: '' };
  const port = createActionPort({ elements: [submit] });
  const local = createBrowserService({
    config: loadConfig({ BROWSER_SUPABASE_URL: PIN, HYPERBROWSER_API_KEY: 'k', BROWSER_WORKSPACE_ORIGINS: ALLOWED }),
    fetchImpl: authFetch, provider: createFakeProvider(), registry: createMemoryRegistry(), browser: port,
    downloadFetcher: fetcherFromFetch(async () => new Response('x')), logger: { info() {}, warn() {}, error() {} },
  });
  await new Promise((r) => local.listen(0, '127.0.0.1', r));
  try {
    const p = local.address().port;
    const call = (path, opts = {}) => fetch(`http://127.0.0.1:${p}${path}`, { ...opts, method: opts.method ?? 'GET', headers: { origin: ALLOWED, 'x-supabase-project': PIN, 'x-supabase-anon-key': 'anon', authorization: 'Bearer tok-a', 'content-type': 'application/json' }, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const started = await call('/api/browser/sessions', { method: 'POST' });
    await call(`/api/browser/sessions/${started.body.sessionId}/action`, { method: 'POST', body: { action: 'inspect' } });
    const r = await call(`/api/browser/sessions/${started.body.sessionId}/action`, { method: 'POST', body: { action: 'click', index: 0, approved: true } });
    assert.equal(r.status, 200, 'the server answers with an approval request, not an error');
    assert.equal(r.body.needsApproval, true);
    assert.equal(typeof r.body.approvalToken, 'string', 'a server-issued token is returned');
    assert.ok(!port.ops.some(([op]) => op === 'click'), 'the click was never performed');
  } finally { await new Promise((r) => local.close(r)); }
});

test('the rate limit is 429 RATE_LIMITED, retryable, with Retry-After and no provider call', async () => {
  const started = await req('/api/browser/sessions', { method: 'POST', headers: { authorization: 'Bearer tok-a' } });
  const id = started.body.sessionId;
  for (let i = 0; i < 3; i += 1) await req(`/api/browser/sessions/${id}/action`, { method: 'POST', body: { action: 'inspect' } });
  const providerBefore = provider.calls.length;
  const r = await req(`/api/browser/sessions/${id}/action`, { method: 'POST', body: { action: 'inspect' } });
  assert.equal(r.status, 429);
  assert.equal(r.body.code, 'RATE_LIMITED');
  assert.equal(r.body.retryable, true);
  assert.ok(Number(r.headers.get('retry-after')) >= 1);
  assert.equal(provider.calls.length, providerBefore);
});

test('unknown paths are 404 NOT_FOUND; wrong methods are 405 METHOD_NOT_ALLOWED', async () => {
  assert.equal((await req('/api/browser/nope')).body.code, 'NOT_FOUND');
  const r = await req('/api/browser/sessions', { method: 'PUT' });
  assert.equal(r.status, 405);
  assert.equal(r.body.code, 'METHOD_NOT_ALLOWED');
});

test('every spec route is routed (not 404): the spec table matches the live router', async () => {
  const sample = (p) => p.replace('{sessionId}', 'sess-x').replace('{downloadId}', 'downloads-zip');
  for (const [method, path] of [...SPEC_ROUTES, ...ADDITIVE_ROUTES]) {
    const r = await req(sample(path), { method, headers: { authorization: 'Bearer wrong' } });
    assert.notEqual(r.body?.code, 'NOT_FOUND', `${method} ${path} is routed`);
    assert.notEqual(r.body?.code, 'METHOD_NOT_ALLOWED', `${method} ${path} accepts the method`);
  }
});
