import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeProjectUrl, pinnedSupabaseOrigin } from './supabase-pin.mjs';

test('the pinned project URL is read from the server environment', () => {
  assert.equal(pinnedSupabaseOrigin({ BROWSER_SUPABASE_URL: 'https://zkvdlbcjytvehiteqklg.supabase.co' }), 'https://zkvdlbcjytvehiteqklg.supabase.co');
});

test('trailing slash and host case normalize to the same origin', () => {
  assert.equal(normalizeProjectUrl('https://ZKVDLBCJYTVEHITEQKLG.supabase.co/'), 'https://zkvdlbcjytvehiteqklg.supabase.co');
  assert.equal(pinnedSupabaseOrigin({ BROWSER_SUPABASE_URL: ' https://zkvdlbcjytvehiteqklg.supabase.co/ ' }), 'https://zkvdlbcjytvehiteqklg.supabase.co');
});

test('missing server configuration fails closed', () => {
  assert.equal(pinnedSupabaseOrigin({}), null);
  assert.equal(pinnedSupabaseOrigin({ BROWSER_SUPABASE_URL: '   ' }), null);
});

test('malformed or non-project server configuration fails closed', () => {
  for (const value of ['not a url', 'http://project.example.test', 'https://user:pw@project.example.test', 'https://project.example.test/path', 'https://project.example.test/?q=1', 'https://project.example.test/#frag', 'https://a.example.test, https://b.example.test']) {
    assert.equal(pinnedSupabaseOrigin({ BROWSER_SUPABASE_URL: value }), null, value);
  }
});

test('malformed request project headers are rejected', () => {
  for (const value of ['', 'not a url', 'http://project.example.test', 'https://user:pw@project.example.test', 'https://project.example.test/path', 'https://project.example.test?x=1', 'https://a.example.test, https://b.example.test']) {
    assert.equal(normalizeProjectUrl(value), null, value);
  }
  assert.equal(normalizeProjectUrl(undefined), null);
  assert.equal(normalizeProjectUrl('x'.repeat(301)), null);
});
