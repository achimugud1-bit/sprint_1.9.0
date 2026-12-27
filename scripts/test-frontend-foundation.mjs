import test from 'node:test';
import assert from 'node:assert/strict';
import { safeMarkdownHref } from '../src/shared/lib/security/safeMarkdownHref.mjs';
import { fetchWithTimeout, RequestTimeoutError } from '../src/shared/lib/http/fetchWithTimeout.mjs';
import { createTaskCompletion } from '../src/entities/task/model/taskCompletion.mjs';

const base = 'https://sprintcommand.example/app/';

test('safe Markdown href accepts HTTP(S), mailto, and same-origin relative links', () => {
  assert.equal(safeMarkdownHref('https://example.com/a', base), 'https://example.com/a');
  assert.equal(safeMarkdownHref('http://example.com', base), 'http://example.com/');
  assert.equal(safeMarkdownHref('mailto:hello@example.com', base), 'mailto:hello@example.com');
  assert.equal(safeMarkdownHref('/settings?tab=cloud#keys', base), '/settings?tab=cloud#keys');
  assert.equal(safeMarkdownHref('#evidence', base), '/app/#evidence');
});

test('safe Markdown href rejects executable, local-file, opaque, and credential URLs', () => {
  for (const value of [
    'javascript:alert(1)', 'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)', 'file:///etc/passwd', 'ftp://example.com/file',
    'https://user:password@example.com/', 'https://example.com/\n@evil.test',
    '', '   ', null, 42,
  ]) assert.equal(safeMarkdownHref(value, base), null, String(value));
});

test('fetchWithTimeout passes through successful responses and preserves caller signal', async () => {
  const caller = new AbortController();
  const response = new Response('ok', { status: 200 });
  const actual = await fetchWithTimeout('/test', { signal: caller.signal }, 100, async (_input, init) => {
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.signal.aborted, false);
    return response;
  });
  assert.equal(actual.status, 200);
});

test('fetchWithTimeout aborts an unresponsive request and exposes a timeout error', async () => {
  await assert.rejects(
    fetchWithTimeout('/slow', {}, 10, (_input, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    })),
    (error) => error instanceof RequestTimeoutError && error.timeoutMs === 10,
  );
});

test('fetchWithTimeout respects a caller abort instead of reporting a timeout', async () => {
  const caller = new AbortController();
  caller.abort(new Error('caller cancelled'));
  await assert.rejects(
    fetchWithTimeout('/cancel', { signal: caller.signal }, 100, (_input, init) => {
      assert.equal(init.signal.aborted, true);
      throw new Error('caller cancelled');
    }),
    (error) => error.message === 'caller cancelled' && !(error instanceof RequestTimeoutError),
  );
});

test('fetchWithTimeout validates timeout values', async () => {
  await assert.rejects(fetchWithTimeout('/bad', {}, 0, async () => new Response()), RangeError);
});

test('task-completion domain constructor records completion and undo timestamps', () => {
  assert.deepEqual(createTaskCompletion('d01-t1', true, 123), {
    taskId: 'd01-t1', done: true, doneAt: 123, updatedAt: 123,
  });
  assert.deepEqual(createTaskCompletion('d01-t1', false, 456), {
    taskId: 'd01-t1', done: false, doneAt: null, updatedAt: 456,
  });
});

test('task-completion domain constructor rejects malformed inputs', () => {
  assert.throws(() => createTaskCompletion('', true, 1), TypeError);
  assert.throws(() => createTaskCompletion('d01-t1', 'yes', 1), TypeError);
  assert.throws(() => createTaskCompletion('d01-t1', true, -1), RangeError);
  assert.throws(() => createTaskCompletion('d01-t1', true, Number.NaN), RangeError);
});
