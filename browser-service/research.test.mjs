import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  cleanQuery, cleanSourceUrl, createResearchProvider, normalizeExtract, normalizeSearch, publishedDate, ResearchError,
} from './research.mjs';
import { createBrowserService } from './server.mjs';

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

test('queries are trimmed, bounded, and free of control characters', () => {
  assert.equal(cleanQuery('  rust   async  '), 'rust async');
  assert.throws(() => cleanQuery('   '), (e) => e.code === 'bad_request');
  assert.throws(() => cleanQuery('x'.repeat(301)), (e) => e.code === 'bad_request');
  assert.throws(() => cleanQuery('a\u0007b'), (e) => e.code === 'bad_request');
  assert.throws(() => cleanQuery(42), (e) => e.code === 'bad_request');
});

test('only public https source addresses are kept, without fragments', () => {
  assert.equal(cleanSourceUrl('https://example.org/a#part'), 'https://example.org/a');
  for (const bad of ['http://example.org', 'https://user:pw@example.org', 'https://localhost/x', 'https://127.0.0.1/', 'https://[::1]/', 'javascript:alert(1)', 'not a url', 'https://intranet/x']) {
    assert.equal(cleanSourceUrl(bad), null, bad);
  }
});

test('a publication date is only reported when the provider gives a readable one', () => {
  assert.equal(publishedDate('Tue, 11 Mar 2025 17:00:00 GMT'), '2025-03-11');
  assert.equal(publishedDate(''), null);
  assert.equal(publishedDate(undefined), null);
  assert.equal(publishedDate('sometime last week'), null);
});

test('search results keep their own URL, title, and date, and drop entries without a valid URL', () => {
  const results = normalizeSearch({
    results: [
      { title: 'Doc', url: 'https://docs.example.org/x', content: 'Snippet text', published_date: 'Tue, 11 Mar 2025 17:00:00 GMT' },
      { title: 'No date', url: 'https://news.example.org/y', content: 'More' },
      { title: 'Bad', url: 'http://plain.example.org/z', content: 'dropped' },
      { content: 'no url at all' },
    ],
  });
  assert.deepEqual(results.map((r) => r.url), ['https://docs.example.org/x', 'https://news.example.org/y']);
  assert.equal(results[0].publishedAt, '2025-03-11');
  assert.equal(results[1].publishedAt, null, 'a missing date stays missing');
  assert.equal(results[1].title, 'No date', 'the title is the one the provider gave');
  assert.equal(normalizeSearch({ results: [{ url: 'https://n.example.org/z', content: 'x' }] })[0].title, 'https://n.example.org/z', 'a missing title falls back to the URL, not an invented name');
});

test('extract reports each requested URL once, as read or failed, and never invents content', () => {
  const requested = ['https://a.example.org/1', 'https://b.example.org/2', 'https://c.example.org/3'];
  const out = normalizeExtract({
    results: [{ url: 'https://a.example.org/1', raw_content: ' Body text ' }],
    failed_results: [{ url: 'https://b.example.org/2', error: 'blocked' }],
  }, requested);
  assert.deepEqual(out.map((s) => s.status), ['read', 'failed', 'failed']);
  assert.equal(out[0].content, 'Body text');
  assert.equal(out[2].error, 'The page did not come back from the reader.');
});

test('with no key the provider is unavailable and every call says so', async () => {
  const provider = createResearchProvider({ apiKey: '   ', fetchImpl: () => { throw new Error('must not be called'); } });
  assert.equal(provider.available, false);
  await assert.rejects(provider.search('anything'), (e) => e.code === 'not_configured' && e.status === 503);
});

test('an empty result list is a real answer, not an error', async () => {
  const provider = createResearchProvider({ apiKey: 'k', fetchImpl: async () => json({ results: [] }) });
  assert.deepEqual(await provider.search('nothing matches'), []);
});

test('provider failures map to named codes without echoing the key', async () => {
  const cases = [
    [async () => json({}, 401), 'provider_rejected'],
    [async () => json({}, 432), 'rate_limited'],
    [async () => json({}, 500), 'provider_unavailable'],
    [async () => { throw Object.assign(new Error('slow'), { name: 'TimeoutError' }); }, 'timeout'],
    [async () => { throw new TypeError('fetch failed'); }, 'provider_unavailable'],
  ];
  for (const [fetchImpl, code] of cases) {
    const provider = createResearchProvider({ apiKey: 'secret-key-value', fetchImpl });
    await assert.rejects(provider.search('q'), (e) => {
      assert.equal(e.code, code);
      assert.doesNotMatch(e.message, /secret-key-value/);
      return true;
    });
  }
});

test('read sends only valid https addresses, at most five, and returns one entry per requested URL', async () => {
  let sent;
  const provider = createResearchProvider({
    apiKey: 'k',
    fetchImpl: async (url, init) => {
      sent = { url, body: JSON.parse(init.body), auth: init.headers.authorization };
      return json({ results: [{ url: 'https://ok.example.org/a', raw_content: 'text' }] });
    },
  });
  const urls = ['https://ok.example.org/a', 'http://nope.example.org', 'https://ok.example.org/b', 'https://ok.example.org/c', 'https://ok.example.org/d', 'https://ok.example.org/e', 'https://ok.example.org/f'];
  const out = await provider.read(urls);
  assert.equal(sent.url, 'https://api.tavily.com/extract');
  assert.equal(sent.auth, 'Bearer k');
  assert.equal(sent.body.urls.length, 4, 'the first five are checked, and only https ones are sent');
  assert.ok(sent.body.urls.every((u) => u.startsWith('https://')));
  assert.equal(out.length, sent.body.urls.length);
  await assert.rejects(provider.read(['http://only-plain.example.org']), (e) => e.code === 'bad_request');
});

// Route tests: the signed-in check and origin check apply to every research route.
const originalFetch = globalThis.fetch;
let server;
let base;
let providerCalls;

before(async () => {
  process.env.BROWSER_WORKSPACE_ORIGINS = 'https://app.example.test';
  delete process.env.HYPERBROWSER_API_KEY;
  const research = createResearchProvider({
    apiKey: 'provider-key',
    fetchImpl: async (url, init) => {
      providerCalls.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith('/search')) return json({ results: [{ title: 'Hit', url: 'https://hit.example.org/p', content: 'c', published_date: '2024-02-01' }] });
      return json({ results: [{ url: 'https://hit.example.org/p', raw_content: 'page text' }] });
    },
  });
  server = createBrowserService({ research });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
});

const signedIn = { origin: 'https://app.example.test', 'x-supabase-project': 'https://proj.example.supabase.co', 'x-supabase-anon-key': 'anon', authorization: 'Bearer token-abc', 'content-type': 'application/json' };

function stubAuth(ok = true) {
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('http://127.0.0.1:')) return originalFetch(url, init); // the test's own calls to the local server
    if (String(url).endsWith('/auth/v1/user')) return ok ? json({ id: 'user-1' }) : json({}, 401);
    throw new Error(`unexpected network call: ${url}`);
  };
}

test('research routes refuse a signed-out caller and a foreign origin', async () => {
  providerCalls = [];
  stubAuth(false);
  const denied = await fetch(`${base}/api/research/search`, { method: 'POST', headers: signedIn, body: JSON.stringify({ query: 'q' }) });
  assert.equal(denied.status, 401);
  const foreign = await fetch(`${base}/api/research/search`, { method: 'POST', headers: { ...signedIn, origin: 'https://evil.example' }, body: JSON.stringify({ query: 'q' }) });
  assert.equal(foreign.status, 403);
  assert.equal(providerCalls.length, 0, 'no provider call happens for a refused request');
});

test('a signed-in search returns results with their URLs and dates, and reports status', async () => {
  providerCalls = [];
  stubAuth(true);
  const status = await fetch(`${base}/api/research/status`, { headers: signedIn });
  assert.deepEqual(await status.json(), { available: true, provider: 'tavily' });
  const search = await fetch(`${base}/api/research/search`, { method: 'POST', headers: signedIn, body: JSON.stringify({ query: '  latest  rules ' }) });
  const body = await search.json();
  assert.equal(search.status, 200);
  assert.deepEqual(body.results, [{ title: 'Hit', url: 'https://hit.example.org/p', snippet: 'c', publishedAt: '2024-02-01' }]);
  assert.equal(providerCalls[0].body.query, 'latest rules');
});

test('a read request returns sources with their status', async () => {
  providerCalls = [];
  stubAuth(true);
  const read = await fetch(`${base}/api/research/read`, { method: 'POST', headers: signedIn, body: JSON.stringify({ urls: ['https://hit.example.org/p'] }) });
  const body = await read.json();
  assert.equal(read.status, 200);
  assert.deepEqual(body.sources, [{ url: 'https://hit.example.org/p', status: 'read', content: 'page text' }]);
});

test('a missing research key reports unavailable on the status route and a named code on search', async () => {
  const bare = createBrowserService({ research: createResearchProvider({ apiKey: '' }) });
  await new Promise((resolve) => bare.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${bare.address().port}`;
  try {
    stubAuth(true);
    const status = await fetch(`${url}/api/research/status`, { headers: signedIn });
    assert.deepEqual(await status.json(), { available: false, provider: 'tavily' });
    const search = await fetch(`${url}/api/research/search`, { method: 'POST', headers: signedIn, body: JSON.stringify({ query: 'q' }) });
    const body = await search.json();
    assert.equal(search.status, 503);
    assert.equal(body.code, 'not_configured');
  } finally {
    await new Promise((resolve) => bare.close(resolve));
  }
});

test('ResearchError carries its code and status', () => {
  const e = new ResearchError('timeout', 'slow', 504);
  assert.equal(e.code, 'timeout');
  assert.equal(e.status, 504);
});
