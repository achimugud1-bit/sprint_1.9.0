import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideCors } from '../../src/http/cors.mjs';
import { resolveRequestId } from '../../src/observability/request-id.mjs';
import { redact, createLogger } from '../../src/observability/redact.mjs';

const allowed = ['https://app.example.com'];

test('CORS reflects only exact configured origins', () => {
  const ok = decideCors('https://app.example.com', allowed);
  assert.equal(ok.allowed, true);
  assert.equal(ok.headers['access-control-allow-origin'], 'https://app.example.com');
  assert.equal(decideCors('https://evil.example.com', allowed).allowed, false);
  assert.equal(decideCors('https://app.example.com.evil.net', allowed).allowed, false);
  assert.equal(decideCors('https://app.example.com:8443', allowed).allowed, false);
});

test('requests without an Origin header are refused, as in the current service', () => {
  const r = decideCors(undefined, allowed);
  assert.equal(r.allowed, false);
  assert.deepEqual(r.headers, {});
});

test('request ids: safe caller ids are kept, unsafe ones are replaced', () => {
  assert.equal(resolveRequestId('abc-123.x'), 'abc-123.x');
  const bad = resolveRequestId('a\r\nSet-Cookie: x');
  assert.match(bad, /^[a-f0-9]{24}$/);
  assert.match(resolveRequestId('x'.repeat(200)), /^[a-f0-9]{24}$/);
  assert.match(resolveRequestId(undefined), /^[a-f0-9]{24}$/);
});

test('redact keeps harmless numeric limits, but masks secrets and page content', () => {
  const out = redact({ maxActionBodyBytes: 16000, maxUploadBodyBytes: 1, anonKey: 'k', text: 'page', context: 'ok' });
  assert.equal(out.maxActionBodyBytes, 16000);
  assert.equal(out.maxUploadBodyBytes, 1);
  assert.equal(out.anonKey, '[redacted]');
  assert.equal(out.text, '[redacted]');
  assert.equal(out.context, 'ok');
});

test('redact recurses into arrays and masks sensitive keys inside them', () => {
  const out = redact({ rows: [{ accessToken: 'zzz', n: 1 }, { ok: true }], list: ['plain', { password: 'p' }] });
  assert.equal(out.rows[0].accessToken, '[redacted]');
  assert.equal(out.rows[0].n, 1);
  assert.equal(out.rows[1].ok, true);
  assert.equal(out.list[0], 'plain');
  assert.equal(out.list[1].password, '[redacted]');
});

test('redact masks sensitive keys, including nested ones', () => {
  const out = redact({ requestId: 'r1', authorization: 'Bearer abc', nested: { accessToken: 'zzz', ok: 1 }, text: 'page text' });
  assert.equal(out.requestId, 'r1');
  assert.equal(out.authorization, '[redacted]');
  assert.equal(out.nested.accessToken, '[redacted]');
  assert.equal(out.nested.ok, 1);
  assert.equal(out.text, '[redacted]');
});

test('logger writes one JSON line without secrets', () => {
  const lines = [];
  const log = createLogger((l) => lines.push(l));
  log.info('request.done', { status: 200, apiKey: 'hb_SECRET' });
  assert.equal(lines.length, 1);
  assert.equal(lines[0].includes('hb_SECRET'), false);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.event, 'request.done');
  assert.equal(parsed.apiKey, '[redacted]');
});
