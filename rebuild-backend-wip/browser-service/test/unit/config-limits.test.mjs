// Validated configuration ceilings. The 25 MB transfer limit is fixed by the contract: configuration can lower
// it, never raise it. Out-of-range values are startup problems, reported by name only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../../src/config/index.mjs';

const base = { BROWSER_SUPABASE_URL: 'https://abcdefgh.supabase.co', HYPERBROWSER_API_KEY: 'hb_secret_value_123' };
const MB25 = 25 * 1024 * 1024;

test('transfer limits default to exactly 25 MB', () => {
  const c = loadConfig(base);
  assert.equal(c.limits.maxDownloadBytes, MB25);
  assert.equal(c.limits.maxUploadBytes, MB25);
  assert.equal(c.limits.maxUploadBodyBytes, Math.ceil(MB25 * 4 / 3) + 32_000);
});

test('a transfer limit above 25 MB is refused as a problem and falls back to 25 MB', () => {
  const c = loadConfig({ ...base, BROWSER_MAX_DOWNLOAD_BYTES: String(MB25 + 1), BROWSER_MAX_UPLOAD_BYTES: '999999999999' });
  assert.equal(c.limits.maxDownloadBytes, MB25);
  assert.equal(c.limits.maxUploadBytes, MB25);
  assert.ok(c.problems.some((p) => p.startsWith('BROWSER_MAX_DOWNLOAD_BYTES must be')));
  assert.ok(c.problems.some((p) => p.startsWith('BROWSER_MAX_UPLOAD_BYTES must be')));
});

test('exactly 25 MB is accepted, and a lower limit is allowed', () => {
  const exact = loadConfig({ ...base, BROWSER_MAX_DOWNLOAD_BYTES: String(MB25) });
  assert.deepEqual(exact.problems.filter((p) => p.includes('DOWNLOAD')), []);
  const lower = loadConfig({ ...base, BROWSER_MAX_DOWNLOAD_BYTES: '1048576' });
  assert.equal(lower.limits.maxDownloadBytes, 1048576);
});

test('zero, negative, fractional and non-numeric values are problems', () => {
  for (const bad of ['0', '-5', '1.5', 'abc']) {
    const c = loadConfig({ ...base, BROWSER_MAX_DOWNLOAD_BYTES: bad });
    assert.equal(c.limits.maxDownloadBytes, MB25, bad);
    assert.ok(c.problems.some((p) => p.includes('BROWSER_MAX_DOWNLOAD_BYTES')), bad);
  }
});

test('timeouts and rate limits have ceilings', () => {
  const c = loadConfig({ ...base, BROWSER_PROVIDER_TIMEOUT_MS: '900000', BROWSER_AUTH_TIMEOUT_MS: '900000', BROWSER_RATE_ACTIONS_PER_MINUTE: '99999999' });
  assert.equal(c.timeouts.providerMs, 20000);
  assert.equal(c.timeouts.authMs, 8000);
  assert.equal(c.rates.actionsPerMinute, 120);
  assert.equal(c.problems.length, 3);
});

test('a problem message names the variable and never echoes the secret or the value', () => {
  const c = loadConfig({ ...base, BROWSER_MAX_DOWNLOAD_BYTES: '26214401' });
  const text = JSON.stringify(c.problems);
  assert.ok(text.includes('BROWSER_MAX_DOWNLOAD_BYTES'));
  assert.ok(!text.includes('26214401'));
  assert.ok(!text.includes('hb_secret_value_123'));
});

test('the port must be a real TCP port', () => {
  assert.equal(loadConfig({ ...base, PORT: '70000' }).port, 8787);
  assert.equal(loadConfig({ ...base, PORT: '65535' }).port, 65535);
});
