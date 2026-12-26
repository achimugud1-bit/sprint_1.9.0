import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    contents: `export { measureKeyboard } from './src/lib/keyboardViewport';
      export { hasChatContent, sameTranscript, stripChatForSync } from './src/lib/aiChat';`,
    loader: 'ts', resolveDir: fileURLToPath(new URL('../', import.meta.url)),
  },
  bundle: true, format: 'esm', platform: 'node', write: false,
});
const { measureKeyboard, hasChatContent, sameTranscript, stripChatForSync } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const phone = (height, layoutHeight, editing = true, width = 360) => ({ width, height, layoutHeight, editing });
const initial = () => measureKeyboard(undefined, phone(780, 780, false));

test('Android adjustResize hides tabs and restores them while the composer is still focused', () => {
  const open = measureKeyboard(initial(), phone(480, 480));
  assert.equal(open.open, true);
  assert.equal(measureKeyboard(open, phone(780, 780)).open, false);
});

test('a browser shrinking only the visual viewport detects and dismisses the keyboard', () => {
  const open = measureKeyboard(initial(), phone(480, 780));
  assert.equal(open.open, true);
  assert.equal(measureKeyboard(open, phone(780, 780)).open, false);
});

test('focus alone or moving the browser toolbar does not hide the tabs', () => {
  const focused = measureKeyboard(initial(), phone(780, 780));
  assert.equal(focused.open, false);
  assert.equal(measureKeyboard(focused, phone(720, 780)).open, false);
});

test('blur does not bring the tabs back before the closing keyboard clears the viewport', () => {
  const open = measureKeyboard(initial(), phone(480, 480));
  const blurred = measureKeyboard(open, phone(500, 500, false));
  assert.equal(blurred.open, true);
  assert.equal(measureKeyboard(blurred, phone(780, 780, false)).open, false);
});

test('rotation does not treat the previous orientation height as a keyboard', () => {
  assert.equal(measureKeyboard(initial(), phone(360, 360, true, 780)).open, false);
});

test('desktop sizing does not enter mobile keyboard mode', () => {
  assert.equal(measureKeyboard(initial(), phone(480, 780, true, 1280)).open, false);
});

test('the shared send guard accepts a document alone but not a blank draft', () => {
  assert.equal(hasChatContent('', 0, 1), true);
  assert.equal(hasChatContent('', 1, 0), true);
  assert.equal(hasChatContent('Hi', 0, 0), true);
  assert.equal(hasChatContent('   ', 0, 0), false);
});

test('a late reply matches only the transcript it started from', () => {
  const turn = { id: 'm1', role: 'user', text: 'Hello', ts: 1 };
  assert.equal(sameTranscript([{ ...turn }], [turn]), true);
  assert.equal(sameTranscript([{ ...turn, text: 'New question' }], [turn]), false);
  assert.equal(sameTranscript([{ ...turn, id: 'm2' }], [turn]), false);
  assert.equal(sameTranscript([turn, { ...turn, id: 'm2' }], [turn]), false);
  assert.equal(sameTranscript(undefined, [turn]), false);
});

test('sync stores that a message had an image without keeping the image itself', () => {
  const chat = { id: 'c1', title: 'Chat', createdAt: 1, updatedAt: 1,
    messages: [{ id: 'm1', role: 'user', text: 'Hello', ts: 1, images: ['data:image/png;base64,unused'] }] };
  const [message] = stripChatForSync(chat).messages;
  assert.equal(message.hadImages, true);
  assert.equal('images' in message, false);
});
