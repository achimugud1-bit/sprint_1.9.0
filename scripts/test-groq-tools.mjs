// Exercise the outgoing request and stream parser without a real key, photo, or network.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setGroqRouteForTesting } from '../src/lib/aiSlots.ts';

// Offline stand-in for the browser service route; the real route is covered by browser-service/ai-slots.test.mjs.
setGroqRouteForTesting({ ok: true, url: 'https://service.test/api/ai/groq/chat?slot=1', headers: { authorization: 'Bearer test' }, secret: 'mock-key' });
import { BROWSER_SEARCH_TOOL, GROQ_MODEL, GROQ_VISION_MODEL, groqChat, groqStream } from '../src/lib/groq.ts';

const readTool = { type: 'function', function: { name: 'read_app', description: 'Read local data', parameters: { type: 'object' } } };
const requestedTools = [BROWSER_SEARCH_TOOL, readTool];
const photo = { role: 'user', content: [{ type: 'text', text: 'Describe this image.' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] };
const plain = { role: 'user', content: 'What is new today?' };
let requests;
let response;
const event = (payload) => `data: ${JSON.stringify(payload)}\r\n\r\n`;
const delta = (content, more = {}) => event({ choices: [{ delta: { content, ...more } }] });
const finish = (reason) => event({ choices: [{ delta: {}, finish_reason: reason }] });
const done = 'data: [DONE]';
const sendCall = (index, id, name, args) => delta('', { tool_calls: [{ index, id, function: { name, arguments: args } }] });
const stream = (...chunks) => new Response(new ReadableStream({ start(controller) {
  const bytes = new TextEncoder();
  for (const chunk of chunks) controller.enqueue(bytes.encode(chunk));
  controller.close();
} }), { headers: { 'Content-Type': 'text/event-stream' } });

beforeEach(() => {
  requests = [];
  response = () => stream(delta('Reply'), finish('stop'), done + '\r\n\r\n');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => 'mock-key' } });
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    if (body.model === GROQ_VISION_MODEL && body.tools?.some((tool) => !['function', 'mcp'].includes(tool.type))) {
      return Response.json({ error: { message: 'tools[0].type must be one of [function, mcp]' } }, { status: 400 });
    }
    return response();
  };
});

test('image request omits browser search but keeps local functions and the image', async () => {
  const stream = await groqStream([photo], { tools: requestedTools });
  assert.equal(stream.text, 'Reply');
  assert.equal(requests.length, 1); // no failed request or second paid attempt
  assert.equal(requests[0].model, GROQ_VISION_MODEL);
  assert.deepEqual(requests[0].tools, [readTool]);
  assert.deepEqual(requests[0].messages, [photo]);
});

test('follow-up messages still omit browser search if an earlier image remains in context', async () => {
  await groqStream([photo, { role: 'assistant', content: 'A sample.' }, { role: 'user', content: 'What else?' }], { tools: requestedTools });
  assert.equal(requests[0].model, GROQ_VISION_MODEL);
  assert.deepEqual(requests[0].tools, [readTool]);
});

test('if no valid vision tools remain, omit the field entirely', async () => {
  await groqStream([photo], { tools: [BROWSER_SEARCH_TOOL] });
  assert.equal(requests[0].model, GROQ_VISION_MODEL);
  assert.equal('tools' in requests[0], false);
});

test('text-only GPT-OSS requests keep Groq browser search enabled', async () => {
  await groqStream([plain], { tools: requestedTools });
  assert.equal(requests[0].model, GROQ_MODEL);
  assert.deepEqual(requests[0].tools, requestedTools);
});

test('model-specific reasoning fields keep reasoning hidden and leave research enabled on text', async () => {
  await groqStream([plain], { tools: requestedTools });
  await groqStream([plain], { tools: requestedTools, deepThinking: true });
  await groqStream([photo], { tools: requestedTools, deepThinking: true });
  response = () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"mode":"action"}', reasoning: 'private' } }] });
  assert.equal(await groqChat([plain], { json: true }), '{"mode":"action"}');
  assert.deepEqual(requests.map((body) => body.reasoning_effort), ['medium', 'high', 'medium', 'low']);
  for (const body of requests.filter((body) => body.model === GROQ_MODEL)) {
    assert.equal(body.include_reasoning, false);
    assert.equal('reasoning_format' in body, false);
  }
  assert.equal(requests[2].reasoning_format, 'hidden');
  assert.equal('include_reasoning' in requests[2], false);
  assert.deepEqual(requests[1].tools, requestedTools);
  assert.deepEqual(requests[2].tools, [readTool]);
});

test('CRLF, split UTF-8, multiline SSE and an unterminated [DONE] marker', async () => {
  const content = new TextEncoder().encode('data: {"choices":\r\ndata: [{"delta":{"content":"a😀", "reasoning":"private"}}]}\r\n\r\n');
  response = () => new Response(new ReadableStream({ start(controller) {
    for (const byte of content) controller.enqueue(Uint8Array.of(byte));
    controller.enqueue(new TextEncoder().encode(finish('stop') + done));
    controller.close();
  } }));
  const visible = [];
  assert.deepEqual(await groqStream([plain], { onDelta: (text) => visible.push(text) }), { text: 'a😀', toolCalls: [] });
  assert.deepEqual(visible, ['a😀']);
});

test('a complete, fragmented tool call and terminal tool_calls are accepted', async () => {
  response = () => stream(sendCall(0, 'call_0', 'read_app', '{"area"'), sendCall(0, undefined, undefined, ':"tasks"}'), finish('tool_calls'), done);
  assert.deepEqual((await groqStream([plain])).toolCalls, [{
    id: 'call_0', type: 'function', function: { name: 'read_app', arguments: '{"area":"tasks"}' },
  }]);
});

test('EOF and missing finish reason are not successful completion', async () => {
  for (const ending of ['', finish('stop'), done]) {
    response = () => stream(delta('Not complete'), ending);
    await assert.rejects(groqStream([plain]), /ended before the reply finished/);
  }
});

test('cutoff, filtering and errors do not turn partial text or tool deltas into a successful reply', async () => {
  for (const [ending, error] of [
    [finish('length'), /output limit/],
    [finish('content_filter'), /filtered/],
    [event({ error: { message: 'Rate limit reached: try again in 10s', code: 'rate_limit_exceeded' } }), /Rate limit reached.*try again in 10s/],
    ['event: error\ndata: {"message":"Service unavailable"}\n\n', /Service unavailable/],
    ['data: {broken}\n\n', /malformed/],
  ]) {
    requests = [];
    response = () => stream(delta('Preamble'), sendCall(0, 'call_0', 'read_app', '{}'), ending, done);
    await assert.rejects(groqStream([plain], { retryDelayMs: 1 }), (e) => error.test(e.message) && requests.length === 1);
  }
});

test('Groq error messages redact API keys and bearer tokens before reaching the chat', async () => {
  response = () => stream(
    'event: error\ndata: {"error":{"message":"Invalid header Bearer mock-key using gsk_secret_12345","code":"invalid_api_key"}}\n\n',
    done,
  );
  await assert.rejects(
    groqStream([plain], { retryDelayMs: 1 }),
    (e) => !e.message.includes('mock-key') && !e.message.includes('gsk_secret_12345') && e.message.includes('[redacted]'),
  );
});

test('one incomplete tool call rejects the whole tool batch', async () => {
  for (const invalid of [sendCall(1, 'call_1', 'read_app', '{'), sendCall(1, 'call_1', undefined, '{}'),
    sendCall(1, 'call_0', 'read_app', '{}'), sendCall(1, 'call_1', 'read_app', '[]'), sendCall(3, 'call_1', 'read_app', '{}')]) {
    response = () => stream(sendCall(0, 'call_0', 'read_app', '{}'), invalid, finish('tool_calls'), done);
    await assert.rejects(groqStream([plain]), /incomplete tool calls/);
  }
  response = () => stream(sendCall(0, 'call_0', 'read_app', '{}'), finish('stop'), done);
  await assert.rejects(groqStream([plain]), /No unfinished tools were run/);
});

test('the reply returns at the terminal marker without waiting for the socket to close', async () => {
  let cancelled = false;
  response = () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(delta('Done') + finish('stop') + done + '\n\n')); },
    cancel() { cancelled = true; },
  }));
  assert.equal((await groqStream([plain])).text, 'Done');
  assert.equal(cancelled, true);
});
