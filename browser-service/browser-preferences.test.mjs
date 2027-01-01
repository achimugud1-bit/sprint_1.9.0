import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  browserActivity, isBrowserSiteTrusted, recordBrowserActivity, setBrowserSiteTrusted, trustedBrowserOrigins,
} from '../src/lib/browserPreferences.ts';

const values = new Map();
beforeEach(() => {
  values.clear();
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
});

test('site permission is persistent per normalized origin and removable', () => {
  assert.deepEqual(setBrowserSiteTrusted('https://example.test/path?x=1', true), ['https://example.test']);
  assert.equal(isBrowserSiteTrusted('https://example.test/another/path'), true);
  assert.equal(isBrowserSiteTrusted('http://example.test/'), false);
  assert.equal(isBrowserSiteTrusted('https://other.example.test/'), false);
  assert.deepEqual(setBrowserSiteTrusted('https://example.test', false), []);
  assert.deepEqual(trustedBrowserOrigins(), []);
});

test('browser activity stores only an action summary and origin, not user-entered text', () => {
  recordBrowserActivity({ sessionId: 'session', action: 'type', site: 'https://example.test', result: 'done' });
  const [entry] = browserActivity();
  assert.equal(entry.action, 'type');
  assert.equal(entry.site, 'https://example.test');
  assert.equal(entry.sessionId, 'session');
  assert.equal('text' in entry, false);
  assert.equal('value' in entry, false);
});
