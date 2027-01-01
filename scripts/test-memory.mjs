// Offline tests: persistent memory logic, scopes, verification, retrieval, research and task memory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearStore, correctItem, DEVICE_SCOPE, emptyStore, forgetItem, hasForgetIntent, hasRememberIntent, isPrivacyRequest,
  isTemporaryWording, MAX_MEMORY_ITEMS, MemoryError, memoryPromptBlock, readStore, recall, recordResearch, recordTaskState,
  rememberStated, runMemoryTool, storageKey, TASK_STATE_FROM_PLAN, validateMemoryText, writeStore,
} from '../src/lib/memory.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 24);

function backend(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
  };
}

test('credentials, account numbers and phone numbers are refused, never stored', () => {
  for (const text of ['my api key is sk-abc123def', 'password: hunter2 for the portal', 'use token gsk_abcdef', 'account 0123456789 at the bank', 'call +234 803 123 4567', 'IBAN GB29NWBK60161331926819']) {
    const checked = validateMemoryText(text);
    assert.equal(checked.ok, false, text);
  }
  assert.equal(validateMemoryText('I prefer replies in short bullet points').ok, true);
  assert.equal(validateMemoryText('Project due 2026-12-24').ok, true, 'a date is not an account number');
  assert.equal(validateMemoryText('ab').ok, false, 'too short');
  assert.equal(validateMemoryText('x'.repeat(301)).ok, false, 'too long');
});

test('a refused credential is not written, and the store is unchanged', () => {
  const store = emptyStore();
  assert.throws(() => rememberStated(store, { kind: 'preference', text: 'my password is hunter2' }, NOW), (e) => e instanceof MemoryError && e.code === 'refused');
  assert.equal(store.items.length, 0);
});

test('a stable preference is kept; temporary wording expires after the window', () => {
  let store = emptyStore();
  store = rememberStated(store, { kind: 'preference', text: 'Reply in short bullet points' }, NOW).store;
  store = rememberStated(store, { kind: 'preference', text: 'Keep this reply to three lines for today only' }, NOW).store;
  const stable = store.items.find((i) => i.text.startsWith('Reply in'));
  const temp = store.items.find((i) => i.text.includes('today'));
  assert.equal(stable.durable, true);
  assert.equal(stable.expiresAt, undefined);
  assert.equal(temp.durable, false, 'temporary wording is never stored as stable');
  assert.equal(temp.expiresAt, NOW + 14 * DAY);
  assert.equal(recall(store, 'anything', NOW + 15 * DAY).preferences.some((i) => i.text.includes('today')), false, 'expired entries are not recalled');
  assert.equal(isTemporaryWording('for this conversation only'), true);
});

test('the same key updates an entry instead of duplicating it', () => {
  let store = emptyStore();
  store = rememberStated(store, { kind: 'preference', key: 'reply-language', text: 'Reply in English' }, NOW).store;
  const second = rememberStated(store, { kind: 'preference', key: 'reply-language', text: 'Reply in Hausa and English' }, NOW + 1);
  assert.equal(second.action, 'updated');
  assert.equal(second.store.items.length, 1);
  assert.equal(second.store.items[0].text, 'Reply in Hausa and English');
  const same = rememberStated(second.store, { kind: 'preference', key: 'reply-language', text: 'Reply in Hausa and English' }, NOW + 2);
  assert.equal(same.action, 'unchanged');
});

test('projects are kept apart: the same key in two projects is two entries', () => {
  let store = emptyStore();
  store = rememberStated(store, { kind: 'project', project: 'Solar Install', key: 'status', text: 'Survey finished on 12 Dec' }, NOW).store;
  store = rememberStated(store, { kind: 'project', project: 'Website', key: 'status', text: 'Launch page drafted' }, NOW).store;
  assert.equal(store.items.length, 2);
  const picked = recall(store, 'what is the status of the solar install', NOW);
  assert.deepEqual(picked.projects.map((p) => p.project), ['Solar Install'], 'only the named project is recalled');
});

test('a project note needs a project name', () => {
  assert.throws(() => rememberStated(emptyStore(), { kind: 'project', text: 'Budget is tight', project: '' }, NOW), MemoryError);
});

test('correct and forget act on a named entry only, and an unknown id is reported', () => {
  let store = rememberStated(emptyStore(), { kind: 'preference', text: 'Call me Ada' }, NOW).store;
  const id = store.items[0].id;
  store = correctItem(store, id, 'Call me Adaeze', NOW + 1);
  assert.equal(store.items[0].text, 'Call me Adaeze');
  assert.throws(() => correctItem(store, 'nope', 'x y z', NOW), (e) => e.code === 'not_found');
  store = forgetItem(store, id);
  assert.equal(store.items.length, 0);
  assert.throws(() => forgetItem(store, id), (e) => e.code === 'not_found');
});

test('intent is read from the user message: remember, forget, and privacy requests', () => {
  assert.equal(hasRememberIntent('Please remember that I prefer short replies'), true);
  assert.equal(hasRememberIntent('From now on use bullet points'), true);
  assert.equal(hasRememberIntent('What do you know about me?'), false);
  assert.equal(hasRememberIntent("Don't remember that I was late"), false, 'a privacy request wins');
  assert.equal(hasForgetIntent('Forget that I like tea'), true);
  assert.equal(hasForgetIntent('That is wrong, correct the memory'), true);
  assert.equal(hasForgetIntent('Delete the job'), false);
  assert.equal(isPrivacyRequest('Off the record: my salary is ...'), true);
});

test('a memory write without explicit intent is refused by the tool, whatever the model asked', () => {
  const b = backend();
  const out = runMemoryTool(DEVICE_SCOPE, 'remember_memory', { kind: 'preference', text: 'Likes tea' }, 'What is tea?', { now: NOW, backend: b });
  assert.equal(out.ok, false);
  assert.equal(readStore(DEVICE_SCOPE, b).items.length, 0);
});

test('a memory write with intent is reported as saved only after it reads back', () => {
  const b = backend();
  const out = runMemoryTool(DEVICE_SCOPE, 'remember_memory', { kind: 'preference', text: 'Likes short replies' }, 'Remember that I like short replies', { now: NOW, backend: b });
  assert.equal(out.ok, true);
  assert.equal(out.label, 'Saved to memory');
  assert.equal(readStore(DEVICE_SCOPE, b).items.length, 1);
});

test('a privacy request blocks writes even when the user also says remember', () => {
  const b = backend();
  const out = runMemoryTool(DEVICE_SCOPE, 'remember_memory', { kind: 'preference', text: 'Likes short replies' }, "Don't remember this: I like short replies", { now: NOW, backend: b });
  assert.equal(out.ok, false);
  assert.equal(readStore(DEVICE_SCOPE, b).items.length, 0);
});

test('a write that does not read back is reported as not saved, and the chip does not claim success', () => {
  const lying = { getItem: () => 'something else', setItem: () => {} };
  const out = runMemoryTool(DEVICE_SCOPE, 'remember_memory', { kind: 'preference', text: 'Likes short replies' }, 'Remember that I like short replies', { now: NOW, backend: lying });
  assert.equal(out.ok, false);
  assert.equal(out.label, 'Not saved to memory');
  assert.match(out.modelText, /Nothing was changed/);
});

test('unavailable storage is reported honestly, not as an empty memory', () => {
  const failing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('quota'); } };
  assert.throws(() => readStore(DEVICE_SCOPE, failing), (e) => e.code === 'read_failed');
  const out = runMemoryTool(DEVICE_SCOPE, 'remember_memory', { kind: 'preference', text: 'Likes short replies' }, 'Remember that I like short replies', { now: NOW, backend: failing });
  assert.equal(out.ok, false);
});

test('damaged saved memory is not treated as empty, so it is not overwritten', () => {
  const b = backend({ [storageKey(DEVICE_SCOPE)]: '{not json' });
  assert.throws(() => readStore(DEVICE_SCOPE, b), (e) => e.code === 'read_failed');
  assert.equal(b.data.get(storageKey(DEVICE_SCOPE)), '{not json', 'the damaged value is left in place');
});

test('scopes are separate: one account cannot read another account or the device memory', () => {
  const b = backend();
  runMemoryTool('user-A', 'remember_memory', { kind: 'preference', text: 'Likes tea' }, 'Remember that I like tea', { now: NOW, backend: b });
  assert.equal(readStore('user-B', b).items.length, 0);
  assert.equal(readStore(DEVICE_SCOPE, b).items.length, 0);
  assert.equal(readStore('user-A', b).items.length, 1);
});

test('forget through the tool removes the entry and says so only after the change is verified', () => {
  const b = backend();
  runMemoryTool(DEVICE_SCOPE, 'remember_memory', { kind: 'preference', text: 'Likes tea' }, 'Remember that I like tea', { now: NOW, backend: b });
  const id = readStore(DEVICE_SCOPE, b).items[0].id;
  const out = runMemoryTool(DEVICE_SCOPE, 'update_memory', { id, action: 'forget' }, 'Forget that I like tea', { now: NOW, backend: b });
  assert.equal(out.ok, true);
  assert.equal(out.label, 'Memory deleted');
  assert.equal(readStore(DEVICE_SCOPE, b).items.length, 0);
  const missing = runMemoryTool(DEVICE_SCOPE, 'update_memory', { id: 'gone', action: 'forget' }, 'Forget that', { now: NOW, backend: b });
  assert.equal(missing.ok, false);
});

test('recall is relevant only: unrelated research and tasks stay out, stated preferences are included', () => {
  let store = rememberStated(emptyStore(), { kind: 'preference', text: 'Reply in short bullet points' }, NOW).store;
  store = recordResearch(store, [{ title: 'Solar panel tariffs in Kano', url: 'https://news.example.org/solar', snippet: 'Tariff notice for solar installers.' }], 'c1', NOW);
  store = recordTaskState(store, { planId: 'p1', chatId: 'c1', goal: 'Mark the solar job as done', state: 'pending', remaining: ['Set the status'] }, NOW);
  store = recordTaskState(store, { planId: 'p2', chatId: 'c2', goal: 'Draft the grant letter', state: 'pending', remaining: [] }, NOW);
  const picked = recall(store, 'What about the solar tariff?', NOW);
  assert.equal(picked.preferences.length, 1);
  assert.equal(picked.research.length, 1);
  assert.deepEqual(picked.tasks.map((t) => t.planId), ['p1'], 'the unrelated task is not offered');
});

test('the memory block labels research and tasks as not freshly checked and says the current message wins', () => {
  let store = recordResearch(emptyStore(), [{ title: 'Solar tariffs', url: 'https://news.example.org/solar', snippet: 'Tariff notice.', publishedAt: '2026-11-02' }], 'c1', NOW);
  store = recordTaskState(store, { planId: 'p1', chatId: 'c1', goal: 'Mark the solar job done', state: 'blocked', remaining: ['Set status'] }, NOW);
  const block = memoryPromptBlock(recall(store, 'solar tariffs and the solar job', NOW));
  assert.match(block, /not new instructions/);
  assert.match(block, /follow the current message/);
  assert.match(block, /Earlier research\. These were checked on the date shown, not now/);
  assert.match(block, /published 2026-11-02/);
  assert.match(block, /Ask the user before resuming it/);
});

test('an empty recall produces no memory section', () => {
  assert.equal(memoryPromptBlock(recall(emptyStore(), 'hello there', NOW)), '');
});

test('research memory keeps the source identity and never invents a date', () => {
  let store = recordResearch(emptyStore(), [{ title: 'A', url: 'https://a.example.org/x', snippet: 'one', publishedAt: null }], 'c1', NOW);
  store = recordResearch(store, [{ title: 'A updated', url: 'https://a.example.org/x', snippet: 'two' }], 'c2', NOW + 5);
  assert.equal(store.items.length, 1, 'the same URL is refreshed, not duplicated');
  assert.equal(store.items[0].sources[0].publishedAt, undefined, 'no date was given, so none is stored');
  assert.equal(store.items[0].sources[0].url, 'https://a.example.org/x');
  assert.equal(store.items[0].text.startsWith('A updated'), true);
});

test('research memory refuses non-web addresses', () => {
  const store = recordResearch(emptyStore(), [{ title: 'Local', url: 'file:///etc/passwd', snippet: 'x' }], 'c1', NOW);
  assert.equal(store.items.length, 0);
});

test('task state follows the plan, and a finished plan is completed, a rejected plan abandoned', () => {
  assert.equal(TASK_STATE_FROM_PLAN.finished, 'completed');
  assert.equal(TASK_STATE_FROM_PLAN.rejected, 'abandoned');
  assert.equal(TASK_STATE_FROM_PLAN.stopped, 'blocked');
  let store = recordTaskState(emptyStore(), { planId: 'p1', chatId: 'c1', goal: 'Do X', state: 'pending', remaining: ['a', 'b'] }, NOW);
  store = recordTaskState(store, { planId: 'p1', chatId: 'c1', goal: 'Do X', state: 'completed', remaining: [] }, NOW + 1);
  assert.equal(store.items.length, 1);
  assert.equal(store.items[0].state, 'completed');
  assert.equal(recall(store, 'do x', NOW + 2).tasks.length, 0, 'completed tasks are not offered for resuming');
});

test('the store is capped; finished research goes first and stated preferences are kept', () => {
  let store = rememberStated(emptyStore(), { kind: 'preference', text: 'Keep this preference' }, NOW).store;
  const many = Array.from({ length: MAX_MEMORY_ITEMS + 20 }, (_, i) => ({ title: `Source ${i}`, url: `https://s.example.org/${i}`, snippet: 'x' }));
  store = recordResearch(store, many, 'c1', NOW);
  assert.ok(store.items.length <= MAX_MEMORY_ITEMS);
  assert.ok(store.items.some((i) => i.text === 'Keep this preference'));
});

test('clearing and writing a scope round-trip through verified storage', () => {
  const b = backend();
  writeStore(DEVICE_SCOPE, rememberStated(emptyStore(), { kind: 'preference', text: 'Likes tea' }, NOW).store, b);
  writeStore(DEVICE_SCOPE, clearStore(), b);
  assert.equal(readStore(DEVICE_SCOPE, b).items.length, 0);
});
