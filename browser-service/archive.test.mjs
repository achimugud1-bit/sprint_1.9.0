import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { ArchiveTransferError, fetchBrowserArchive, readArchiveBounded } from './archive.mjs';
import { MAX_BROWSER_TRANSFER_BYTES } from './transfers.mjs';

const LIMIT = MAX_BROWSER_TRANSFER_BYTES; // 25 MB = 26,214,400 bytes
const MB = 1024 * 1024;

// Local HTTP server. `handler(res, req)` controls the response. `closed` resolves when the client
// tears down the connection before the handler ended the response, which proves upstream cancellation.
async function serve(handler) {
  const state = { closedEarly: false, ended: false, sockets: new Set() };
  const server = createServer((req, res) => {
    res.on('close', () => { if (!res.writableFinished) state.closedEarly = true; });
    Promise.resolve(handler(res, req, state)).then(() => { state.ended = true; }, () => {});
  });
  server.on('connection', (socket) => { state.sockets.add(socket); socket.on('close', () => state.sockets.delete(socket)); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/archive.zip`;
  return {
    url,
    state,
    async close() {
      for (const socket of state.sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

// Waits until predicate() is true or the deadline passes.
async function waitFor(predicate, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return true;
}

// Writes without end until the client disconnects, waiting for 'drain' under backpressure so the
// stream keeps flowing rather than stalling.
function endless(res, fill) {
  const block = Buffer.alloc(MB, fill);
  const pump = () => {
    while (!res.destroyed) {
      if (!res.write(block)) { res.once('drain', pump); return; }
    }
  };
  pump();
}

// Writes `total` bytes in pieces without a Content-Length header, so Node sends chunked encoding.
async function writeChunked(res, total, piece = MB) {
  const block = Buffer.alloc(piece, 0x5a);
  let sent = 0;
  while (sent < total) {
    const size = Math.min(piece, total - sent);
    if (!res.write(size === piece ? block : block.subarray(0, size))) {
      await new Promise((resolve) => res.once('drain', resolve));
    }
    sent += size;
    if (res.destroyed) return;
  }
  res.end();
}

async function expectRejects(promise, code) {
  const error = await promise.then(() => null, (err) => err);
  assert.ok(error, 'expected the download to be refused');
  assert.ok(error instanceof ArchiveTransferError, `unexpected error: ${error?.message}`);
  assert.equal(error.code, code);
  return error;
}

// ── Size limit at and past 25 MB, streamed over local HTTP ────────────────────────────────────

test('a chunked archive of exactly 25 MB is returned complete', async () => {
  const server = await serve((res) => writeChunked(res, LIMIT));
  try {
    const bytes = await fetchBrowserArchive(server.url);
    assert.equal(bytes.length, LIMIT);
    assert.equal(bytes[0], 0x5a);
    assert.equal(bytes[LIMIT - 1], 0x5a);
  } finally { await server.close(); }
});

test('a chunked archive one byte over 25 MB is refused with no bytes returned', async () => {
  const server = await serve((res) => writeChunked(res, LIMIT + 1));
  try {
    const result = await fetchBrowserArchive(server.url).then((b) => ({ b }), (error) => ({ error }));
    assert.ok(result.error, 'must not return an oversized archive');
    assert.equal(result.b, undefined);
    assert.equal(result.error.code, 'tooLarge');
    assert.equal(result.error.message, 'The download archive exceeds the 25 MB workspace limit.');
  } finally { await server.close(); }
});

test('an exact 25 MB archive with a matching Content-Length is returned', async () => {
  const server = await serve((res) => {
    res.writeHead(200, { 'content-length': String(LIMIT), 'content-type': 'application/zip' });
    return writeChunked(res, LIMIT);
  });
  try {
    assert.equal((await fetchBrowserArchive(server.url)).length, LIMIT);
  } finally { await server.close(); }
});

test('a Content-Length declaring one byte over 25 MB is refused before any body is read, and cancelled', async () => {
  const server = await serve((res) => {
    res.writeHead(200, { 'content-length': String(LIMIT + 1), 'content-type': 'application/zip' });
    return writeChunked(res, LIMIT + 1);
  });
  try {
    await expectRejects(fetchBrowserArchive(server.url), 'tooLarge');
    assert.equal(await waitFor(() => server.state.closedEarly), true, 'the body was cancelled, not read');
  } finally { await server.close(); }
});

// ── Content-Length is never trusted alone ─────────────────────────────────────────────────────

function fakeResponse(body, headers = {}, init = {}) {
  const stream = new ReadableStream({
    start(controller) {
      for (const part of body) controller.enqueue(new Uint8Array(part));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers, ...init });
}

test('missing Content-Length: a small chunked body is returned complete', async () => {
  const bytes = await readArchiveBounded(fakeResponse([Buffer.from('ab'), Buffer.from('cd')]));
  assert.equal(bytes.toString(), 'abcd');
});

test('missing Content-Length: a body over the limit is refused while streaming', async () => {
  const chunks = [Buffer.alloc(MB), Buffer.alloc(MB), Buffer.alloc(MB)];
  await expectRejects(readArchiveBounded(fakeResponse(chunks), { maxBytes: 2 * MB }), 'tooLarge');
});

test('under-declared Content-Length: a body longer than declared is refused, not returned truncated or whole', async () => {
  const response = fakeResponse([Buffer.alloc(40 * MB)], { 'content-length': '10' });
  await expectRejects(readArchiveBounded(response), 'tooLarge');
});

test('under-declared Content-Length within the limit is refused as incomplete', async () => {
  const response = fakeResponse([Buffer.from('hello world')], { 'content-length': '5' });
  await expectRejects(readArchiveBounded(response), 'incomplete');
});

test('over-declared Content-Length with a short body is refused as incomplete', async () => {
  const response = fakeResponse([Buffer.from('short')], { 'content-length': '500' });
  await expectRejects(readArchiveBounded(response), 'incomplete');
});

test('a misleadingly large Content-Length is refused before reading, even when the body is small', async () => {
  const response = fakeResponse([Buffer.from('tiny')], { 'content-length': String(LIMIT + 1) });
  await expectRejects(readArchiveBounded(response), 'tooLarge');
});

test('a malformed or duplicated Content-Length is ignored and the stream limit decides', async () => {
  const malformed = await readArchiveBounded(fakeResponse([Buffer.from('ok')], { 'content-length': 'abc' }));
  assert.equal(malformed.toString(), 'ok');
  const negative = await readArchiveBounded(fakeResponse([Buffer.from('ok')], { 'content-length': '-5' }));
  assert.equal(negative.toString(), 'ok');
  const duplicated = await readArchiveBounded(fakeResponse([Buffer.from('ok')], { 'content-length': '2, 2' }));
  assert.equal(duplicated.toString(), 'ok');
});

test('a content-encoded body ignores Content-Length, which counts compressed bytes', async () => {
  const response = fakeResponse([Buffer.from('decoded payload')], { 'content-length': '5', 'content-encoding': 'gzip' });
  assert.equal((await readArchiveBounded(response)).toString(), 'decoded payload');
});

test('an empty body with a zero Content-Length is an empty archive, and a non-zero declaration with no body is refused', async () => {
  assert.equal((await readArchiveBounded(new Response(null, { status: 200, headers: { 'content-length': '0' } }))).length, 0);
  await expectRejects(readArchiveBounded(new Response(null, { status: 200, headers: { 'content-length': '9' } })), 'incomplete');
});

// ── Interrupted and timed-out transfers ───────────────────────────────────────────────────────

test('a chunked transfer interrupted mid-body is refused and nothing partial is returned', async () => {
  const server = await serve((res) => {
    res.write(Buffer.alloc(MB, 1));
    setTimeout(() => res.socket?.destroy(), 50);
  });
  try {
    const result = await fetchBrowserArchive(server.url).then((b) => ({ b }), (error) => ({ error }));
    assert.equal(result.b, undefined, 'a partial archive must never be returned');
    assert.equal(result.error.code, 'interrupted');
  } finally { await server.close(); }
});

test('a declared transfer cut short by the connection is refused as interrupted', async () => {
  const server = await serve((res) => {
    res.writeHead(200, { 'content-length': String(4 * MB) });
    res.write(Buffer.alloc(MB, 2));
    setTimeout(() => res.socket?.destroy(), 50);
  });
  try {
    await expectRejects(fetchBrowserArchive(server.url), 'interrupted');
  } finally { await server.close(); }
});

test('a transfer that stalls mid-body times out and returns nothing', async () => {
  const server = await serve((res) => {
    res.write(Buffer.alloc(1024, 3)); // headers and some data, then silence
  });
  try {
    const started = Date.now();
    await expectRejects(fetchBrowserArchive(server.url, { timeoutMs: 300 }), 'timedOut');
    assert.ok(Date.now() - started < 3000, 'timed out promptly');
    assert.equal(await waitFor(() => server.state.closedEarly), true, 'the stalled transfer was cancelled');
  } finally { await server.close(); }
});

test('a server that never sends headers times out', async () => {
  const server = await serve(() => new Promise(() => {}));
  try {
    await expectRejects(fetchBrowserArchive(server.url, { timeoutMs: 300 }), 'timedOut');
  } finally { await server.close(); }
});

// ── Non-OK responses, early cancellation, and cleanup ─────────────────────────────────────────

test('a non-OK response is refused and its endless body is cancelled, not read', async () => {
  const server = await serve((res) => {
    res.writeHead(503, { 'content-type': 'application/zip' });
    // Keeps streaming until the client disconnects; a client that reads it would never finish.
    endless(res, 4);
  });
  try {
    const started = Date.now();
    await expectRejects(fetchBrowserArchive(server.url), 'unavailable');
    assert.ok(Date.now() - started < 3000, 'refused without reading the endless body');
    assert.equal(await waitFor(() => server.state.closedEarly), true, 'the non-OK body was cancelled upstream');
  } finally { await server.close(); }
});

test('an oversized endless stream is cut off at the limit and the upstream is cancelled', async () => {
  const server = await serve((res) => {
    endless(res, 5);
  });
  try {
    const started = Date.now();
    await expectRejects(fetchBrowserArchive(server.url, { maxBytes: 4 * MB }), 'tooLarge');
    assert.ok(Date.now() - started < 5000, 'stopped at the limit instead of buffering forever');
    assert.equal(await waitFor(() => server.state.closedEarly), true, 'upstream stream was cancelled');
  } finally { await server.close(); }
});

test('the caller can cancel an in-flight transfer, which frees the upstream connection', async () => {
  // Slow trickle, so the caller's abort lands long before the 25 MB limit could be reached.
  const server = await serve((res) => {
    const timer = setInterval(() => { if (res.destroyed) clearInterval(timer); else res.write(Buffer.alloc(1024, 6)); }, 5);
    res.on('close', () => clearInterval(timer));
  });
  try {
    const controller = new AbortController();
    const pending = fetchBrowserArchive(server.url, { signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await expectRejects(pending, 'cancelled');
    assert.equal(await waitFor(() => server.state.closedEarly), true);
  } finally { await server.close(); }
});

test('an already-aborted caller signal refuses the transfer without reading', async () => {
  let reads = 0;
  const controller = new AbortController();
  controller.abort();
  const fetchImpl = async () => { reads += 1; return fakeResponse([Buffer.from('x')]); };
  await expectRejects(fetchBrowserArchive('http://unused.invalid/', { signal: controller.signal, fetchImpl }), 'cancelled');
  assert.equal(reads, 0, 'the caller was refused before any fetch');
});

test('an aborted fake stream resolves as cancelled, never as a short successful read', async () => {
  // A reader cancelled mid-stream reports done; the abort check must still refuse, not return partial bytes.
  const controller = new AbortController();
  let pushed = false;
  const stream = new ReadableStream({
    pull(c) { if (!pushed) { pushed = true; c.enqueue(new Uint8Array(10)); } else { controller.abort(); c.close(); } },
  });
  await expectRejects(readArchiveBounded(new Response(stream), { signal: controller.signal }), 'cancelled');
});

test('the caller can cancel while the request is still waiting for headers', async () => {
  const server = await serve(() => new Promise(() => {}));
  try {
    const controller = new AbortController();
    const pending = fetchBrowserArchive(server.url, { signal: controller.signal, timeoutMs: 10_000 });
    setTimeout(() => controller.abort(), 100);
    await expectRejects(pending, 'cancelled');
  } finally { await server.close(); }
});
