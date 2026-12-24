// Offline tests: history budgets, draft approval, guarded receipts and render pace.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildChatContext, classifierInput, historyBeforeDraft, isGroqImage, MAX_MSGS,
  retrySource, sameTranscript, stripForPersist, updateChatTranscript,
} from '../src/lib/aiChat.ts';
import { parseApproval, parseMode } from '../src/lib/artifacts.ts';
import { GROQ_MODEL, GROQ_VISION_MODEL, modelForGroq } from '../src/lib/groq.ts';
import { nextLength, TYPING_TICK_MS } from '../src/lib/typing.ts';

const msg = (id, fields = {}) => ({ id, role: 'user', text: id, ts: 1, ...fields });
const photo = (base64) => `data:image/png;base64,${base64}`;
const imgs = (messages) => messages.flatMap(({ content }) => Array.isArray(content)
  ? content.filter((part) => part.type === 'image_url').map((part) => part.image_url.url) : []);
const content = (messages) => messages.map(({ content }) => typeof content === 'string'
  ? content : content.filter((part) => part.type === 'text').map((part) => part.text).join('\n')).join('\n');

const state = (messages) => ({ activeId: 'elsewhere', chats: [
  { id: 'origin', createdAt: 0, updatedAt: Date.now(), title: 'Original', messages },
  { id: 'elsewhere', createdAt: 0, updatedAt: 1, title: 'Different', messages: [msg('other')] },
] });

test('approval requires a whole, attachment-free draft', () => {
  assert.deepEqual(parseApproval('  approved pAb_2 \n'), { approved: true, planId: 'pAb_2' });
  for (const draft of ['APPROVED pAb_2 but do not run it', 'APPROVED pAb_2\nCancel instead',
    'APPROVED pAb_2.', 'APPROVED\npAb_2', 'Do not approve pAb_2']) {
    assert.equal(parseApproval(draft).approved, false, draft);
  }
  assert.equal(parseApproval('APPROVED pAb_2', true).approved, false);
});

test('send the newest three compatible images in order and label missing/omitted images', () => {
  const a = photo('AAA='), b = photo('BBB='), c = photo('CCC='), d = photo('DDD=');
  const context = buildChatContext([
    msg('one', { images: [a] }), msg('two', { images: [b] }), msg('three', { hadImages: true }),
    msg('four', { text: 'Compare these', images: [c, 'data:image/gif;base64,EEE=', d] }),
  ]);
  assert.deepEqual(imgs(context), [b, c, d]);
  assert.equal(context.at(-1).content[0].text.startsWith('Compare these'), true);
  assert.match(content(context), /Older attached image.*omitted/);
  assert.match(content(context), /an attached image is no longer available/i);
  assert.equal(modelForGroq(context), GROQ_VISION_MODEL);
  assert.equal(isGroqImage(photo('A'.repeat(4_000_000))), false);
  assert.equal(isGroqImage('https://example.test/photo.png'), false);
});

test('older text and documents are bounded without losing latest text or sending sliced JSON', () => {
  const longText = 'LATEST '.repeat(8_000);
  const preceding = Array.from({ length: 50 }, (_, i) => msg(`prior-${i}`, { text: 'earlier '.repeat(2_000) }));
  preceding.at(-1).docs = [{ name: 'older.json', text: JSON.stringify({ older: 'j'.repeat(22_000) }) },
    { name: 'older.txt', text: 'o'.repeat(26_000) }];
  const history = [...preceding, msg('new', { text: longText, docs: [
    { name: 'full.json', text: JSON.stringify({ whole: 'j'.repeat(21_000) }) },
    { name: 'source-truncated.json', text: '{"partial"\n\n…[truncated at 24000 characters]' },
  ] })];
  const context = buildChatContext(history);
  assert.ok(context.length <= 24);
  assert.ok(context.at(-1).content.startsWith(longText));
  assert.ok(content(context).length - longText.length < 70_000);
  const full = /Attached file: full\.json\n([^\n]+)/.exec(content(context))[1];
  assert.equal(JSON.parse(full).whole.length, 21_000);
  assert.doesNotMatch(content(context), /Attached file: (?:older|source-truncated)\.json/);
  assert.match(content(context), /attachment\(s\) omitted/);
  assert.match(content(context), /Attachment text shortened/);
});

test('the edit prefix and retry history route only images actually sent', () => {
  const history = [msg('edit'), msg('first answer', { role: 'assistant' }), msg('with image', { images: [photo('AAA=')] }), msg('reply', { role: 'assistant' })];
  const outgoingEdit = [...historyBeforeDraft(history, 'edit'), msg('edited text')];
  assert.equal(modelForGroq(buildChatContext(outgoingEdit)), GROQ_MODEL);
  assert.equal(modelForGroq(buildChatContext(retrySource(history).history)), GROQ_VISION_MODEL);
  const withoutImage = stripForPersist(state(history)).chats.find((c) => c.id === 'origin').messages;
  const unavailable = buildChatContext(retrySource(withoutImage).history);
  assert.equal(modelForGroq(unavailable), GROQ_MODEL);
  assert.match(content(unavailable), /reattach/);
});

test('classifier keeps recent dialogue for follow-ups and excludes attachment contents', () => {
  const latest = 'Start "quoted"\n' + 'text'.repeat(5_000) + 'end';
  const output = classifierInput([
    ...Array.from({ length: 12 }, (_, i) => msg(`old-${i}`, { text: `old text ${i}` })),
    msg('context', { role: 'assistant', text: 'Do you mean the outreach entry for July?' }),
    msg('latest', { text: latest, images: [photo('AAA=')], docs: [{ name: 'abc.json', text: 'PRIVATE DOC' }] }),
  ]);
  const parsed = JSON.parse(output);
  assert.equal(parsed.recent.length, 6);
  assert.match(parsed.recent.at(-1).text, /outreach entry for July/);
  assert.match(parsed.latest, /^Start "quoted"/);
  assert.match(parsed.latest, /end$/);
  assert.ok(output.length < 5500);
  assert.doesNotMatch(output, /old text 0|PRIVATE DOC|image\/png/);
  assert.equal(parseMode('{ "mode": "action" }', true), 'action');
  assert.equal(parseMode('Do not choose "action"', true), null);
  assert.equal(parseMode('{"mode":"action","other":1}', true), null);
});

test('a write that settles after Stop can save its factual receipt in the originating chat', async () => {
  const user = msg('write');
  const origin = state([user]);
  const stop = new AbortController();
  let finishWrite;
  const write = new Promise((resolve) => { finishWrite = resolve; });
  stop.abort();
  finishWrite({ label: 'Marked done', ok: true });
  const receipt = msg('receipt', { role: 'assistant', chips: [await write] });
  const updated = updateChatTranscript(origin, 'origin', [user], (messages) => [...messages, receipt]);
  assert.equal(updated.activeId, 'elsewhere');
  assert.deepEqual(updated.chats.find((c) => c.id === 'origin').messages[1].chips, [{ label: 'Marked done', ok: true }]);
  assert.equal(retrySource(updated.chats.find((c) => c.id === 'origin').messages), null);
  assert.equal(updated.chats.find((c) => c.id === 'elsewhere'), origin.chats[1]);
  assert.throws(() => stop.signal.throwIfAborted(), { name: 'AbortError' });
});

test('guarded receipt commits reject deleted or newer transcripts, even when only chip/plan state changed', () => {
  const plan = msg('proposal', { role: 'assistant', planId: 'once' });
  const revised = { ...plan, planId: undefined, chips: [{ label: 'Already applied', ok: true }] };
  const update = () => { assert.fail('stale update should not run'); };
  assert.equal(updateChatTranscript(state([revised]), 'origin', [plan], update), null);
  assert.equal(updateChatTranscript(state([plan]), 'deleted', [plan], update), null);
  const withImage = msg('photo', { images: [photo('AAA=')] });
  assert.ok(sameTranscript(stripForPersist(state([withImage])).chats[0].messages, [withImage]));
  const atCap = Array.from({ length: MAX_MSGS }, (_, i) => msg(`m${i}`));
  const saved = updateChatTranscript(state(atCap), 'origin', atCap, (messages) => [...messages, revised]);
  assert.equal(saved.chats[0].messages.length, MAX_MSGS);
  assert.equal(saved.chats[0].messages.at(-1), revised);
});

test('the typing cadence is ~40 characters/sec even with a long backlog and keeps emoji whole', () => {
  const long = 'x'.repeat(10_000);
  let shown = 0;
  for (let i = 0; i < 1000 / TYPING_TICK_MS; i++) shown = nextLength(shown, long);
  assert.equal(shown, 40);
  assert.equal(nextLength(0, 'a😀bc'), 3);
  assert.equal(nextLength(3, 'a😀bc'), 5);
});
