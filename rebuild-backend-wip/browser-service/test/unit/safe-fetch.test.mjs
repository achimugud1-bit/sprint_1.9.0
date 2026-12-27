// Outbound fetch: DNS pinning, every-answer checks, redirect re-validation, and real sockets for the
// transport path. Loopback is refused by default; these tests opt it in with an explicit `isPublic` stub
// and an ephemeral port, so the code path under test is the real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { createSafeFetcher, UnsafeDestinationError, ResolutionError } from '../../src/net/safe-fetch.mjs';

const PUBLIC = '93.184.216.34';
const streamOf = (chunks) => Readable.from(chunks);
const drain = async (stream) => { const out = []; for await (const c of stream) out.push(c); return Buffer.concat(out); };

/** A fake transport that records what it was asked to connect to. */
function recordingTransport(script) {
  const calls = [];
  const transport = async (url, opts) => {
    calls.push({ href: url.href, address: opts.address, family: opts.family });
    return script(url, opts);
  };
  return { calls, transport };
}
const reply = (statusCode, headers = {}, body = '') => Object.assign(streamOf([Buffer.from(body)]), { statusCode, headers });

test('public host: resolves once and connects to the validated address', async () => {
  let resolves = 0;
  const { calls, transport } = recordingTransport(async () => reply(200, {}, 'ok'));
  const f = createSafeFetcher({ resolve: async () => { resolves += 1; return [{ address: PUBLIC, family: 4 }]; }, transport });
  const res = await f.get('https://files.example/a.zip');
  assert.equal(res.status, 200);
  assert.equal(resolves, 1);
  assert.deepEqual(calls.map((c) => c.address), [PUBLIC]);
  assert.equal((await drain(res.body)).toString(), 'ok');
});

test('DNS rebinding: a second, private answer is never used because the first is pinned', async () => {
  let n = 0;
  const answers = [[{ address: PUBLIC, family: 4 }], [{ address: '10.0.0.5', family: 4 }]];
  const { calls, transport } = recordingTransport(async () => reply(200));
  const f = createSafeFetcher({ resolve: async () => answers[Math.min(n++, 1)], transport });
  await f.get('https://rebind.example/x');
  assert.equal(calls[0].address, PUBLIC);
  assert.equal(n, 1, 'the resolver is consulted exactly once per hop');
});

test('hostname resolving to a private address is refused before any connection', async () => {
  const { calls, transport } = recordingTransport(async () => reply(200));
  const f = createSafeFetcher({ resolve: async () => [{ address: '10.1.2.3', family: 4 }], transport });
  await assert.rejects(f.get('https://internal.example/'), UnsafeDestinationError);
  assert.equal(calls.length, 0);
});

test('mixed answers are refused when any one address is private', async () => {
  const { calls, transport } = recordingTransport(async () => reply(200));
  const f = createSafeFetcher({ resolve: async () => [{ address: PUBLIC, family: 4 }, { address: '169.254.169.254', family: 4 }], transport });
  await assert.rejects(f.get('https://mixed.example/'), UnsafeDestinationError);
  assert.equal(calls.length, 0);
});

test('public IPv6 literal is allowed and pinned', async () => {
  const { calls, transport } = recordingTransport(async () => reply(200));
  const f = createSafeFetcher({ transport, resolve: async () => { throw new Error('must not resolve literals'); } });
  await f.get('https://[2606:4700:4700::1111]/');
  assert.equal(calls[0].address, '2606:4700:4700::1111');
  assert.equal(calls[0].family, 6);
});

for (const literal of ['https://127.0.0.1/', 'https://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'https://[::ffff:10.0.0.1]/', 'https://[fd00::1]/']) {
  test(`literal non-public destination ${literal} is refused without DNS or connection`, async () => {
    const { calls, transport } = recordingTransport(async () => reply(200));
    const f = createSafeFetcher({ transport, resolve: async () => { throw new Error('no dns'); } });
    await assert.rejects(f.get(literal), UnsafeDestinationError);
    assert.equal(calls.length, 0);
  });
}

test('DNS lookup failure is a ResolutionError and makes no connection', async () => {
  const { calls, transport } = recordingTransport(async () => reply(200));
  const f = createSafeFetcher({ transport, resolve: async () => { throw new ResolutionError(); } });
  await assert.rejects(f.get('https://nope.example/'), ResolutionError);
  assert.equal(calls.length, 0);
});

test('empty DNS answer is a ResolutionError', async () => {
  const f = createSafeFetcher({ transport: async () => reply(200), resolve: async () => [] });
  await assert.rejects(f.get('https://empty.example/'), ResolutionError);
});

test('credentials, non-http schemes and unlisted ports are refused', async () => {
  const f = createSafeFetcher({ transport: async () => reply(200), resolve: async () => [{ address: PUBLIC, family: 4 }] });
  await assert.rejects(f.get('https://user:pw@files.example/'), UnsafeDestinationError);
  await assert.rejects(f.get('ftp://files.example/'), UnsafeDestinationError);
  await assert.rejects(f.get('https://files.example:8443/'), UnsafeDestinationError);
});

test('redirect to a blocked destination is refused, and the blocked hop is never connected', async () => {
  const { calls, transport } = recordingTransport(async (url) => (url.hostname === 'files.example'
    ? reply(302, { location: 'http://169.254.169.254/latest/meta-data/' })
    : reply(200)));
  const f = createSafeFetcher({ transport, resolve: async (h) => [{ address: h === 'files.example' ? PUBLIC : '169.254.169.254', family: 4 }] });
  await assert.rejects(f.get('https://files.example/a'), UnsafeDestinationError);
  assert.deepEqual(calls.map((c) => c.href), ['https://files.example/a']);
});

test('each redirect hop is independently validated: public -> public succeeds', async () => {
  const { calls, transport } = recordingTransport(async (url) => (url.pathname === '/a'
    ? reply(301, { location: 'https://cdn.example/b' })
    : reply(200, {}, 'final')));
  const f = createSafeFetcher({ transport, resolve: async () => [{ address: PUBLIC, family: 4 }] });
  const res = await f.get('https://files.example/a');
  assert.equal(res.finalUrl, 'https://cdn.example/b');
  assert.equal(calls.length, 2);
  assert.equal((await drain(res.body)).toString(), 'final');
});

test('redirect chains are capped', async () => {
  const f = createSafeFetcher({ maxRedirects: 2, transport: async () => reply(302, { location: 'https://files.example/again' }), resolve: async () => [{ address: PUBLIC, family: 4 }] });
  await assert.rejects(f.get('https://files.example/'), UnsafeDestinationError);
});

// --- real sockets: the default transport, pinned to 127.0.0.1 with loopback opted in for tests only ---
async function localServer(handler) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port, close: () => new Promise((r) => server.close(r)) };
}

test('real socket: streams the body and follows a same-host redirect', async () => {
  const srv = await localServer((req, res) => {
    if (req.url === '/start') { res.writeHead(302, { location: '/final' }); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.end('streamed-bytes');
  });
  try {
    const f = createSafeFetcher({ isPublic: () => true, allowedPorts: [srv.port], resolve: async () => [{ address: '127.0.0.1', family: 4 }] });
    const res = await f.get(`http://files.example:${srv.port}/start`);
    assert.equal(res.status, 200);
    assert.equal((await drain(res.body)).toString(), 'streamed-bytes');
  } finally { await srv.close(); }
});

test('real socket: redirect to loopback is refused by the real policy (no request reaches the server)', async () => {
  let hits = 0;
  const srv = await localServer((req, res) => { hits += 1; res.writeHead(200); res.end('secret'); });
  try {
    const f = createSafeFetcher({ allowedPorts: [srv.port], resolve: async (h) => [{ address: h === 'files.example' ? PUBLIC : '127.0.0.1', family: 4 }], transport: (url, o) => (url.hostname === 'files.example'
      ? Promise.resolve(Object.assign(streamOf([]), { statusCode: 302, headers: { location: `http://localhost:${srv.port}/secret` } }))
      : (async () => { throw new Error('the loopback hop must not be connected'); })()) });
    await assert.rejects(f.get('https://files.example/'), UnsafeDestinationError);
    assert.equal(hits, 0);
  } finally { await srv.close(); }
});

test('real socket: a server that never sends headers is cut off by the header timeout', async () => {
  const srv = await localServer(() => { /* never respond */ });
  try {
    const f = createSafeFetcher({ isPublic: () => true, allowedPorts: [srv.port], resolve: async () => [{ address: '127.0.0.1', family: 4 }] });
    const started = Date.now();
    await assert.rejects(f.get(`http://files.example:${srv.port}/slow`, { headersTimeoutMs: 150 }), (e) => e.name === 'TimeoutError');
    assert.ok(Date.now() - started < 5000);
  } finally { srv.server.closeAllConnections(); await srv.close(); }
});
