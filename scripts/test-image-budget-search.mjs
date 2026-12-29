// MOCKED tests (no network): one image budget for every source, and a web search that is never dropped silently.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setGroqRouteForTesting } from '../src/lib/aiSlots.ts';

// Offline stand-in for the browser service route; the real route is covered by browser-service/ai-slots.test.mjs.
setGroqRouteForTesting({ ok: true, url: 'https://service.test/api/ai/groq/chat?slot=1', headers: { authorization: 'Bearer test' }, secret: 'mock-key' });
import { fitImageBudget, GROQ_VISION_MODEL_ID, imageLimitFor, QWEN_IMAGE_LIMIT } from '../src/lib/imageBudget.ts';
import { MAX_CHAT_IMAGES, buildChatContext } from '../src/lib/aiChat.ts';
import { BROWSER_SEARCH_TOOL, GROQ_MODEL, GROQ_VISION_MODEL, groqStream } from '../src/lib/groq.ts';

const img = (name) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${Buffer.from(name).toString('base64')}` } });
const urls = (messages) => messages.flatMap((m) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image_url').map((p) => p.image_url.url) : []));
const text = (value) => ({ type: 'text', text: value });

test('the image model limit is 3, and the text model takes no images', () => {
  assert.equal(GROQ_VISION_MODEL_ID, 'qwen/qwen3.8-27b');
  assert.equal(QWEN_IMAGE_LIMIT, 3);
  assert.equal(imageLimitFor(GROQ_VISION_MODEL), 3);
  assert.equal(imageLimitFor(GROQ_MODEL), 0);
  assert.equal(MAX_CHAT_IMAGES, imageLimitFor(GROQ_VISION_MODEL_ID), 'chat context uses the same limit as the request guard');
});

test('three attached images and a screenshot become three images: the oldest is left out, the newest is kept', () => {
  const messages = [
    { role: 'user', content: [text('photo 1'), img('a')] },
    { role: 'user', content: [text('photo 2'), img('b')] },
    { role: 'user', content: [text('photo 3'), img('c')] },
    { role: 'user', content: [text('screenshot'), img('shot')] },
  ];
  const before = JSON.stringify(messages);
  const fitted = fitImageBudget(messages, 3);
  assert.equal(fitted.omitted, 1);
  assert.equal(urls(fitted.messages).length, 3);
  assert.deepEqual(urls(fitted.messages), [img('b'), img('c'), img('shot')].map((p) => p.image_url.url));
  assert.match(JSON.stringify(fitted.messages[0]), /An earlier image was left out: the model accepts up to 3 images/);
  assert.equal(JSON.stringify(messages), before, 'the input is not changed');
});

test('several images in one message count one by one, and text is kept', () => {
  const messages = [{ role: 'user', content: [text('two shots'), img('x'), img('y'), img('z')] }];
  const fitted = fitImageBudget(messages, 3);
  assert.equal(fitted.omitted, 0, 'three images fit exactly');
  const over = fitImageBudget([{ role: 'user', content: [text('four'), img('w'), ...messages[0].content.slice(1)] }], 3);
  assert.equal(over.omitted, 1);
  assert.equal(over.messages[0].content[0].text, 'four', 'the user text is kept');
});

test('a request that already fits is returned unchanged', () => {
  const messages = [{ role: 'system', content: 'rules' }, { role: 'user', content: [text('q'), img('a')] }];
  const fitted = fitImageBudget(messages, 3);
  assert.equal(fitted.omitted, 0);
  assert.deepEqual(fitted.messages, messages);
  assert.deepEqual(fitImageBudget([{ role: 'user', content: 'plain' }], 0), { messages: [{ role: 'user', content: 'plain' }], omitted: 0 });
});

test('chat context never carries more images than the limit, even with older attachments', () => {
  const history = [1, 2, 3, 4, 5].map((n) => ({
    id: `m${n}`, role: 'user', text: `photo ${n}`, ts: n, images: [`data:image/jpeg;base64,${Buffer.from(`p${n}`).toString('base64')}`],
  }));
  const context = buildChatContext(history);
  assert.ok(urls(context).length <= 3, `context carries ${urls(context).length} images`);
});

// Groq request tests: fetch is stubbed; the request body is what is checked.
const event = (payload) => `data: ${JSON.stringify(payload)}\r\n\r\n`;
const delta = (content) => event({ choices: [{ delta: { content } }] });
const finish = (reason) => event({ choices: [{ delta: {}, finish_reason: reason }] });
const done = 'data: [DONE]\r\n\r\n';
const sseStream = (...chunks) => () => new Response(new ReadableStream({ start(controller) {
  const bytes = new TextEncoder();
  for (const chunk of chunks) controller.enqueue(bytes.encode(chunk));
  controller.close();
} }), { headers: { 'Content-Type': 'text/event-stream' } });
const readTool = { type: 'function', function: { name: 'read_app', description: 'Read local data', parameters: { type: 'object' } } };

let requests;
let responses;
beforeEach(() => {
  requests = [];
  responses = [];
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => 'mock-key', setItem() {}, removeItem() {} } });
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    const next = responses.length > 1 ? responses.shift() : responses[0];
    return typeof next === 'function' ? next(options) : next;
  };
});

test('the request sent to the image model never carries more than 3 images, whatever the caller passes', async () => {
  responses = [sseStream(delta('ok'), finish('stop'), done)];
  const photos = [1, 2, 3, 4].map((n) => ({ role: 'user', content: [text(`p${n}`), img(`n${n}`)] }));
  await groqStream([{ role: 'system', content: 'rules' }, ...photos], { retryDelayMs: 1 });
  assert.equal(requests[0].model, GROQ_VISION_MODEL);
  assert.equal(urls(requests[0].messages).length, 3);
});

test('a requested web search is reported as not used when the reply carries an image', async () => {
  responses = [sseStream(delta('It looks like a desk.'), finish('stop'), done)];
  const photo = { role: 'user', content: [text('What is this?'), img('desk')] };
  const result = await groqStream([photo], { tools: [BROWSER_SEARCH_TOOL, readTool], retryDelayMs: 1 });
  assert.deepEqual(requests[0].tools, [readTool], 'the image model is not offered web search');
  assert.equal(result.webSearchSkipped, true);
  assert.equal(result.webSearchSkipReason, 'model_images');
});

test('a text reply that is offered web search reports no skip', async () => {
  responses = [sseStream(delta('Answer'), finish('stop'), done)];
  const result = await groqStream([{ role: 'user', content: 'What is new today?' }], { tools: [BROWSER_SEARCH_TOOL, readTool], retryDelayMs: 1 });
  assert.equal(requests[0].tools.some((tool) => tool.type === 'browser_search'), true);
  assert.equal(result.webSearchSkipped, undefined);
  assert.equal(result.webSearchSkipReason, undefined);
});

test('a web search that fails partway through is reported as an error, not hidden', async () => {
  responses = [
    sseStream('event: error\ndata: {"error":{"message":"browser_search tool failed: upstream search error","code":"tool_use_failed"}}\n\n', done),
    sseStream(delta('Answered without web search'), finish('stop'), done),
  ];
  const result = await groqStream([{ role: 'user', content: 'What is new today?' }], { tools: [BROWSER_SEARCH_TOOL, readTool], retryDelayMs: 1 });
  assert.equal(result.text, 'Answered without web search');
  assert.equal(result.webSearchSkipped, true);
  assert.equal(result.webSearchSkipReason, 'error');
  assert.equal(requests.length, 2);
});
