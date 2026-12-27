import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, normalizeProjectOrigin, parseOriginList, describeConfig } from '../../src/config/index.mjs';

const pin = 'https://abcdefgh.supabase.co';
const ok = { BROWSER_SUPABASE_URL: pin, HYPERBROWSER_API_KEY: 'hb_test_key' };

test('normalizeProjectOrigin keeps only a plain https origin', () => {
  assert.equal(normalizeProjectOrigin('https://abcdefgh.supabase.co/'), pin);
  assert.equal(normalizeProjectOrigin('https://abcdefgh.supabase.co/rest/v1'), null);
  assert.equal(normalizeProjectOrigin('https://abcdefgh.supabase.co?x=1'), null);
  assert.equal(normalizeProjectOrigin('http://abcdefgh.supabase.co'), null);
  assert.equal(normalizeProjectOrigin('https://user:pw@abcdefgh.supabase.co'), null);
  assert.equal(normalizeProjectOrigin('not a url'), null);
  assert.equal(normalizeProjectOrigin(undefined), null);
});

test('a valid environment has no problems and applies defaults', () => {
  const c = loadConfig(ok);
  assert.deepEqual([...c.problems], []);
  assert.equal(c.port, 8787);
  assert.equal(c.supabase.projectOrigin, pin);
  assert.equal(c.limits.maxDownloadBytes, 25 * 1024 * 1024);
  assert.equal(c.limits.maxActionBodyBytes, 16000);
  assert.ok(Object.isFrozen(c) && Object.isFrozen(c.limits));
});

test('missing pin and provider key are reported by name, without throwing', () => {
  const c = loadConfig({});
  assert.equal(c.supabase.projectOrigin, null);
  assert.ok(c.problems.some((p) => p.includes('BROWSER_SUPABASE_URL')));
  assert.ok(c.problems.some((p) => p.includes('HYPERBROWSER_API_KEY')));
});

test('a malformed numeric setting is a problem and falls back to the default', () => {
  const c = loadConfig({ ...ok, PORT: '0', BROWSER_PROVIDER_TIMEOUT_MS: 'abc' });
  assert.equal(c.port, 8787);
  assert.equal(c.timeouts.providerMs, 20000);
  assert.equal(c.problems.length, 2);
});

test('parseOriginList accepts bare origins and reports the rest', () => {
  const good = parseOriginList('https://a.example, https://a.example,https://b.example:8443');
  assert.deepEqual(good.origins, ['https://a.example', 'https://b.example:8443']);
  assert.deepEqual(good.problems, []);
  const bad = parseOriginList('https://a.example/path,https://c.example?x=1');
  assert.deepEqual(bad.origins, []);
  assert.equal(bad.problems.length, 2);
});

test('describeConfig never includes the provider key', () => {
  const c = loadConfig({ ...ok, HYPERBROWSER_API_KEY: 'hb_SECRET_123' });
  assert.equal(c.hyperbrowserApiKey, 'hb_SECRET_123');
  const text = JSON.stringify(describeConfig(c));
  assert.equal(text.includes('hb_SECRET_123'), false);
  assert.equal(describeConfig(c).providerConfigured, true);
});
