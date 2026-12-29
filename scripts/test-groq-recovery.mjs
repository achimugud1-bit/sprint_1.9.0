// Offline tests for Groq error extraction, redaction, and safe recovery paths.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setGroqRouteForTesting } from '../src/lib/aiSlots.ts';

// Offline stand-in for the browser service route; the real route is covered by browser-service/ai-slots.test.mjs.
setGroqRouteForTesting({ ok: true, url: 'https://service.test/api/ai/groq/chat?slot=1', headers: { authorization: 'Bearer test' }, secret: 'mock-key' });
import {
  BROWSER_SEARCH_TOOL, GROQ_MODEL, GROQ_VISION_MODEL, GroqError,
  extractGroqErrorDetails, groqChat, groqStream, isGroqAuthError, isGroqRateLimitError,
  parseRetryAfterSec, sanitizeGroqErrorText,
} from '../src/lib/groq.ts';

const readTool = { type: 'function', function: { name: 'read_app', description: 'Read local data', parameters: { type: 'object' } } };
const requestedTools = [BROWSER_SEARCH_TOOL, readTool];
const plain = { role: 'user', content: 'What is new today?' };
const event = (payload) => `data: ${JSON.stringify(payload)}\r\n\r\n`;
const delta = (content, more = {}) => event({ choices: [{ delta: { content, ...more } }] });
const finish = (reason) => event({ choices: [{ delta: {}, finish_reason: reason }] });
const done = 'data: [DONE]\r\n\r\n';
const sseStream = (...chunks) => () => new Response(new ReadableStream({ start(controller) {
  const bytes = new TextEncoder();
  for (const chunk of chunks) controller.enqueue(bytes.encode(chunk));
  controller.close();
} }), { headers: { 'Content-Type': 'text/event-stream' } });

let requests;
let responseQueue;

beforeEach(() => {
  requests = [];
  responseQueue = [];
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => 'mock-secret-key-123', setItem() {}, removeItem() {} },
  });
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    const next = responseQueue.length > 1 ? responseQueue.shift() : responseQueue[0];
    return typeof next === 'function' ? next(options) : next;
  };
});

test('sanitizeGroqErrorText strips keys, bearer tokens, HTML noise, and clips length', () => {
  const raw = '  <p>Upstream failed for Bearer gsk_abc123 and key mock-secret-key-123</p>  ' + 'x'.repeat(400);
  const cleaned = sanitizeGroqErrorText(raw, 'mock-secret-key-123');
  assert.doesNotMatch(cleaned, /gsk_abc123|mock-secret-key-123|<p>/);
  assert.match(cleaned, /Bearer \[redacted\]/);
  assert.match(cleaned, /\[redacted\]/);
  assert.ok(cleaned.length <= 281);
});

test('parseRetryAfterSec extracts seconds from headers and natural Groq wait hints', () => {
  assert.equal(parseRetryAfterSec('3'), 3);
  assert.equal(parseRetryAfterSec(undefined, 'Rate limit reached. Please try again in 1.5s.'), 1.5);
  assert.equal(parseRetryAfterSec(undefined, 'Please try again in 450ms'), 0.45);
  assert.equal(parseRetryAfterSec(undefined, 'Try again in 2m 15s'), 135);
  assert.equal(parseRetryAfterSec(undefined, 'Try again in 3 minutes'), 180);
  assert.equal(parseRetryAfterSec(undefined, 'No wait info'), undefined);
});

test('extractGroqErrorDetails handles OpenAI/Groq envelopes, x_groq errors, and plain strings', () => {
  assert.deepEqual(
    extractGroqErrorDetails({ error: { message: 'Invalid API Key', type: 'invalid_request_error', code: 'invalid_api_key' } }, { fallbackStatus: 401 }),
    { message: 'Invalid API Key', type: 'invalid_request_error', code: 'invalid_api_key', status: 401, retryAfterSec: undefined },
  );
  assert.deepEqual(
    extractGroqErrorDetails({ x_groq: { error: { message: 'Gateway timeout', code: 504 } } }),
    { message: 'Gateway timeout', type: undefined, code: undefined, status: 504, retryAfterSec: undefined },
  );
  assert.equal(extractGroqErrorDetails('Plain error text').message, 'Plain error text');
});

test('SSE event: error surfaces structured, plain-text, and empty error causes clearly', async () => {
  responseQueue = [sseStream('event: error\ndata: {"error":{"message":"Unsupported reasoning parameter","type":"invalid_request_error","code":"invalid_request_error"}}\n\n', done)];
  await assert.rejects(groqStream([plain], { retryDelayMs: 1 }), (e) =>
    e instanceof GroqError && /Unsupported reasoning parameter/.test(e.message) && /invalid_request_error/.test(e.message) && requests.length === 1);

  requests = [];
  responseQueue = [sseStream('event: error\ndata: Upstream provider rejected the stream\n\n', done)];
  await assert.rejects(groqStream([plain], { retryDelayMs: 1 }), (e) =>
    /Upstream provider rejected the stream/.test(e.message) && requests.length === 1);

  requests = [];
  responseQueue = [sseStream('event: error\n\n', done), sseStream('event: error\n\n', done)];
  await assert.rejects(groqStream([plain], { retryDelayMs: 1 }), (e) =>
    /without details/.test(e.message) && requests.length === 2);
});

test('non-OK HTTP errors in groqStream and groqChat surface real response bodies and flags', async () => {
  responseQueue = [() => Response.json({ error: { message: 'Invalid API Key', code: 'invalid_api_key' } }, { status: 401 })];
  await assert.rejects(groqStream([plain], { retryDelayMs: 1 }), (e) =>
    isGroqAuthError(e) && /Invalid API Key/.test(e.message) && /Settings → Groq AI/.test(e.message) && requests.length === 1);

  requests = [];
  responseQueue = [() => Response.json({ error: { message: 'Request too large for model: limit 8000 tokens' } }, { status: 413 })];
  await assert.rejects(groqStream([plain], { retryDelayMs: 1 }), (e) =>
    /size or context limit/i.test(e.message) && /limit 8000 tokens/.test(e.message) && requests.length === 1);

  requests = [];
  responseQueue = [() => Response.json({ error: { message: 'Rate limit reached on tokens per minute (TPM). Please try again in 18s.', code: 'rate_limit_exceeded' } }, { status: 429 })];
  await assert.rejects(groqStream([plain], { retryDelayMs: 1, maxAutoWaitSec: 4 }), (e) =>
    isGroqRateLimitError(e) && /tokens per minute/.test(e.message) && requests.length === 1);

  requests = [];
  responseQueue = [() => Response.json({ error: { message: 'tools[0].type must be one of [function, mcp]' } }, { status: 400 })];
  await assert.rejects(groqChat([plain], { retryDelayMs: 1 }), (e) =>
    /HTTP 400/.test(e.message) && /tools\[0\]\.type must be one of \[function, mcp\]/.test(e.message) && requests.length === 1);

  requests = [];
  responseQueue = [() => Response.json({ error: { message: 'Model decommissioned' } }, { status: 200 })];
  await assert.rejects(groqChat([plain], { retryDelayMs: 1 }), (e) => /Model decommissioned/.test(e.message));
});

test('in-stream transient error before any output retries once and recovers transparently', async () => {
  responseQueue = [
    sseStream('event: error\ndata: {"error":{"message":"Internal server error","code":"internal_server_error"}}\n\n', done),
    sseStream(delta('Recovered reply'), finish('stop'), done),
  ];
  const result = await groqStream([plain], { retryDelayMs: 1 });
  assert.equal(result.text, 'Recovered reply');
  assert.equal(requests.length, 2);

  // Plain-English transient message without a code also recovers before output
  requests = [];
  responseQueue = [
    sseStream('event: error\ndata: {"error":{"message":"Internal server error"}}\n\n', done),
    sseStream(delta('Recovered plain English'), finish('stop'), done),
  ];
  const plainOk = await groqStream([plain], { retryDelayMs: 1 });
  assert.equal(plainOk.text, 'Recovered plain English');
  assert.equal(requests.length, 2);
});

test('in-stream transient error after partial text never retries and rejects with partial text and real cause', async () => {
  responseQueue = [
    sseStream(delta('Partial answer'), 'event: error\ndata: {"error":{"message":"Internal server error","code":"internal_server_error"}}\n\n', done),
    sseStream(delta('Should never run'), finish('stop'), done),
  ];
  await assert.rejects(groqStream([plain], { retryDelayMs: 1 }), (e) =>
    e instanceof GroqError && /Internal server error/.test(e.message) && e.partialText === 'Partial answer' && requests.length === 1);
});

test('transient error that persists on retry stops after one retry and surfaces the real cause', async () => {
  responseQueue = [
    () => Response.json({ error: { message: 'Service overloaded', code: 'service_unavailable' } }, { status: 503 }),
    () => Response.json({ error: { message: 'Service overloaded', code: 'service_unavailable' } }, { status: 503 }),
  ];
  await assert.rejects(groqStream([plain], { retryDelayMs: 1 }), (e) =>
    e instanceof GroqError && /HTTP 503/.test(e.message) && /Service overloaded/.test(e.message) && requests.length === 2);
});

test('short-wait rate limit retries once and recovers, while long-wait rate limit does not auto-retry', async () => {
  responseQueue = [
    () => Response.json({ error: { message: 'Rate limit reached. Please try again in 0.1s.', code: 'rate_limit_exceeded' } }, { status: 429 }),
    sseStream(delta('After brief wait'), finish('stop'), done),
  ];
  const recovered = await groqStream([plain], { retryDelayMs: 1, maxAutoWaitSec: 4 });
  assert.equal(recovered.text, 'After brief wait');
  assert.equal(requests.length, 2);

  requests = [];
  responseQueue = [
    () => Response.json({ error: { message: 'Rate limit reached. Please try again in 20s.', code: 'rate_limit_exceeded' } }, { status: 429 }),
    sseStream(delta('Should not be called'), finish('stop'), done),
  ];
  await assert.rejects(groqStream([plain], { retryDelayMs: 1, maxAutoWaitSec: 4 }), (e) =>
    isGroqRateLimitError(e) && /20s/.test(e.message) && requests.length === 1);
});

test('browser_search failure on GPT-OSS retries once without browser_search and updates prompt honestly', async () => {
  const messages = [
    {
      role: 'system',
      content: 'Be concise.\nUse browser_search for current facts, not for timeless questions or app data. Cite sources with Markdown links; do not send app details in search queries.',
    },
    plain,
  ];
  responseQueue = [
    sseStream('event: error\ndata: {"error":{"message":"browser_search tool failed: upstream search error","code":"tool_use_failed"}}\n\n', done),
    sseStream(delta('Answered without web search'), finish('stop'), done),
  ];
  const result = await groqStream(messages, { tools: requestedTools, retryDelayMs: 1 });
  assert.equal(result.text, 'Answered without web search');
  assert.equal(result.webSearchSkipped, true);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].tools, requestedTools);
  assert.deepEqual(requests[1].tools, [readTool]);
  assert.equal(requests[1].model, GROQ_MODEL);
  assert.match(requests[1].messages[0].content, /Web search is unavailable for this reply\. Do not claim to have checked current sources\./);
  assert.doesNotMatch(requests[1].messages[0].content, /Use browser_search for current facts/);
});

test('aborted requests do not retry during recovery delay', async () => {
  const ac = new AbortController();
  responseQueue = [
    () => Response.json({ error: { message: 'Service overloaded' } }, { status: 503 }),
    sseStream(delta('Should not run'), finish('stop'), done),
  ];
  const promise = groqStream([plain], { signal: ac.signal, retryDelayMs: 500 });
  setTimeout(() => ac.abort(), 15);
  await assert.rejects(promise, (e) => e?.name === 'AbortError' && requests.length === 1);
});

test('mid-stream network interruption recovers before output and reports real cause after output', async () => {
  const brokenStream = () => new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError('network connection reset')); },
  }));
  responseQueue = [brokenStream, sseStream(delta('Recovered after reset'), finish('stop'), done)];
  const ok = await groqStream([plain], { retryDelayMs: 1 });
  assert.equal(ok.text, 'Recovered after reset');
  assert.equal(requests.length, 2);

  requests = [];
  const midBroken = () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(delta('Started…'))); },
    pull(controller) { controller.error(new TypeError('connection dropped')); },
  }));
  responseQueue = [midBroken, sseStream(delta('Should not run'), finish('stop'), done)];
  await assert.rejects(groqStream([plain], { retryDelayMs: 1 }), (e) =>
    e instanceof GroqError && /stream was interrupted: connection dropped/.test(e.message) && e.partialText === 'Started…' && requests.length === 1);
});

test('vision model requests never include browser_search even on error', async () => {
  const photo = { role: 'user', content: [{ type: 'text', text: 'Describe' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] };
  responseQueue = [
    () => Response.json({ error: { message: 'browser_search unsupported' } }, { status: 400 }),
  ];
  await assert.rejects(groqStream([photo], { tools: requestedTools, retryDelayMs: 1 }), (e) => /browser_search unsupported/.test(e.message));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, GROQ_VISION_MODEL);
  assert.deepEqual(requests[0].tools, [readTool]);
});

test('mid-stream Groq parse/tool_use_failed errors recover before output (dropping browser_search when active) and never run failed_generation', async () => {
  const messages = [
    {
      role: 'system',
      content: 'Be concise.\nUse browser_search for current facts, not for timeless questions or app data. Cite sources with Markdown links; do not send app details in search queries.',
    },
    plain,
  ];
  responseQueue = [
    sseStream(
      event({ choices: [{ delta: { role: 'assistant', content: '' } }] }),
      'event: error\ndata: {"error":{"message":"Parsing failed. The model generated output that could not be parsed","type":"invalid_request_error","code":"output_parse_failed","failed_generation":"{\\"name\\":\\"write_app\\",\\"arguments\\":{\\"x\\":1}}"}}\n\n',
      done,
    ),
    sseStream(delta('Recovered cleanly'), finish('stop'), done),
  ];
  const res = await groqStream(messages, { tools: requestedTools, retryDelayMs: 1 });
  assert.equal(res.text, 'Recovered cleanly');
  assert.deepEqual(res.toolCalls, []);
  assert.equal(res.webSearchSkipped, true);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].tools, [readTool]);

  // After partial text was emitted, mid-stream parse failure never retries
  requests = [];
  responseQueue = [
    sseStream(
      delta('Started…'),
      'event: error\ndata: {"error":{"message":"Tool call validation failed","code":"tool_use_failed","failed_generation":"bad"}}\n\n',
      done,
    ),
    sseStream(delta('Should not run'), finish('stop'), done),
  ];
  await assert.rejects(groqStream([plain], { retryDelayMs: 1 }), (e) =>
    e instanceof GroqError && e.kind === 'parse_failure' && e.partialText === 'Started…' && requests.length === 1);
});

test('top-level SSE error payloads, string 524 codes, and finish_reason=error are surfaced and recovered safely', async () => {
  // Top-level error JSON without nested { error: ... } wrapper before output -> recovers
  responseQueue = [
    sseStream(event({ message: 'Upstream error: 524 A timeout occurred', code: '524' }), done),
    sseStream(delta('After 524 recovery'), finish('stop'), done),
  ];
  const recovered = await groqStream([plain], { retryDelayMs: 1 });
  assert.equal(recovered.text, 'After 524 recovery');
  assert.equal(requests.length, 2);

  // finish_reason: 'error' with finish_details surfaces the real message
  requests = [];
  responseQueue = [
    sseStream(
      event({ choices: [{ delta: { content: 'Part' } }] }),
      event({ choices: [{ delta: {}, finish_reason: 'error', finish_details: { message: 'Generation stopped by upstream' } }] }),
      done,
    ),
  ];
  await assert.rejects(groqStream([plain], { retryDelayMs: 1 }), (e) =>
    /Generation stopped by upstream/.test(e.message) && e.partialText === 'Part' && requests.length === 1);
});
