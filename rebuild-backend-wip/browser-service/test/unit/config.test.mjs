import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, normalizeProjectOrigin, parseOriginList, ConfigError, describeConfig } from '../../src/config/index.mjs';

const pin = 'https://abcdefgh.supabase.co';

test('normalizeProjectOrigin keeps only the https origin', () => {
  assert.equal(normalizeProjectOrigin('https://abcdefgh.supabase.co/'), pin);
  assert.equal(normalizeProjectOrigin('https://abcdefgh.supabase.co/rest/v1'), pin);
  assert.equal(normalizeProjectOrigin('http://abcdefgh.supabase.co'), null);
  assert.equal(normalizeProjectOrigin('https://user:pw@abcdefgh.supabase.co'), null);
  assert.equal(normalizeProjectOrigin('not a url'), null);
  assert.equal(normalizeProjectOrigin(''), null);
  assert.equal(normalizeProjectOrigin(undefined), null);
});

test('loadConfig fails fast when the project pin is missing or malformed', () => {
  assert.throws(() => loadConfig({}), ConfigError);
  assert.throws(() => loadConfig({ BROWSER_SUPABASE_URL: 'http://x.supabase.co' }), ConfigError);
});

test('loadConfig applies defaults and freezes the result', () => {
  const c = loadConfig({ BROWSER_SUPABASE_URL: pin });
  assert.equal(c.port, 8787);
  assert.equal(c.supabase.projectOrigin, pin);
  assert.deepEqual(c.allowedOrigins, []);
  assert.equal(c.limits.maxDownloadBytes, 25 * 1024 * 1024);
  assert.equal(c.hyperbrowserApiKey, null);
  assert.ok(Object.isFrozen(c));
  assert.ok(Object.isFrozen(c.limits));
});

test('loadConfig rejects non-positive integers', () => {
  assert.throws(() => loadConfig({ BROWSER_SUPABASE_URL: pin, PORT: '0' }), ConfigError);
  assert.throws(() => loadConfig({ BROWSER_SUPABASE_URL: pin, BROWSER_PROVIDER_TIMEOUT_MS: 'abc' }), ConfigError);
});

test('parseOriginList accepts bare origins only', () => {
  assert.deepEqual(parseOriginList('https://a.example, https://a.example,https://b.example:8443'),
    ['https://a.example', 'https://b.example:8443']);
  assert.throws(() => parseOriginList('https://a.example/path'), ConfigError);
  assert.throws(() => parseOriginList('https://a.example?x=1'), ConfigError);
  assert.throws(() => parseOriginList('not-an-origin'), ConfigError);
});

test('describeConfig never includes the provider key', () => {
  const c = loadConfig({ BROWSER_SUPABASE_URL: pin, HYPERBROWSER_API_KEY: 'hb_SECRET_123' });
  const text = JSON.stringify(describeConfig(c));
  assert.equal(c.hyperbrowserApiKey, 'hb_SECRET_123');
  assert.equal(text.includes('hb_SECRET_123'), false);
  assert.equal(describeConfig(c).providerConfigured, true);
});
