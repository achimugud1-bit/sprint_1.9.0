// Node 24: the real store with an in-memory database, to test saved-guide deletion end to end.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { registerHooks } from 'node:module';

const source = new URL('../src/', import.meta.url).href;
const mocks = {
  'zustand': `export function create(factory) {
    let state;
    const get = () => state;
    const set = (value) => { state = { ...state, ...(typeof value === 'function' ? value(state) : value) }; };
    state = factory(set, get);
    return Object.assign((selector) => selector(state), { getState: get, setState: set });
  }`,
  '../lib/db': 'export const { db, newId, enqueue } = globalThis.guideDeleteTest;',
  '../data/guideDay1.md?raw': 'export default "## Day 1";',
};
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(source)) {
      if (Object.hasOwn(mocks, specifier)) return { url: `mock:${specifier}`, shortCircuit: true };
      if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith('mock:')) return { format: 'module', source: mocks[url.slice(5)], shortCircuit: true };
    return next(url, context);
  },
});

// In-memory guides table and outbox. The outbox supports the filter-and-delete the store uses.
const guideRows = new Map();
const outbox = [];
let keepGuides = false; // simulates a storage delete that silently does nothing
const db = {
  guides: {
    get: async (dayN) => guideRows.get(dayN),
    put: async (row) => { guideRows.set(row.dayN, structuredClone(row)); },
    delete: async (dayN) => { if (!keepGuides) guideRows.delete(dayN); },
  },
  outbox: {
    filter: (predicate) => ({ delete: async () => { for (let i = outbox.length - 1; i >= 0; i -= 1) if (predicate(outbox[i])) outbox.splice(i, 1); } }),
  },
  transaction: async (_mode, ...args) => args.pop()(),
};
globalThis.guideDeleteTest = {
  db,
  newId: () => 'id',
  enqueue: async (tbl, op, rowId, payload) => { outbox.push({ tbl, op, rowId, payload: JSON.stringify(payload) }); },
};
const { useStore } = await import('../src/store/useStore.ts');
hook.deregister();

const day5 = () => ({
  dayN: 5, title: 'DAY 5', updatedAt: 50, raw: '## DAY 5',
  sections: [
    { id: 'intro', title: 'Intro', body: 'Overview' },
    { id: 't-d05-t1', title: 'TASK 1 · Find leads', body: 'Lead steps', taskId: 'd05-t1' },
    { id: 't-d05-t2', title: 'TASK 2 · Send', body: 'Send steps', taskId: 'd05-t2' },
  ],
});
const day1 = () => ({ dayN: 1, title: 'DAY 1', updatedAt: 0, raw: '## DAY 1', sections: [{ id: 't-d01-t2', title: 'TASK 2 · Check', body: 'Check', taskId: 'd01-t2' }] });

beforeEach(() => {
  guideRows.clear();
  outbox.length = 0;
  keepGuides = false;
  useStore.setState({ guides: {} });
});

/** Saves the guides into both the in-memory store and the fake storage, as the app does. */
async function seed(...rows) {
  const guides = {};
  for (const row of rows) { guides[row.dayN] = row; await db.guides.put(row); }
  useStore.setState({ guides });
}

test('a whole-day guide is removed from memory and storage, and any queued upload of it is purged', async () => {
  await seed(day5());
  outbox.push({ tbl: 'guides', op: 'upsert', rowId: '5', payload: '{}' }, { tbl: 'touches', op: 'upsert', rowId: 't1', payload: '{}' });
  await useStore.getState().deleteGuide(5);
  assert.equal(useStore.getState().guides[5], undefined);
  assert.equal(guideRows.get(5), undefined);
  assert.deepEqual(outbox.map((item) => `${item.tbl}:${item.rowId}`), ['touches:t1'], 'only the guide upload is removed; unrelated queued work stays');
});

test('a whole-day deletion queues no cloud delete, because the server does not accept guide deletes yet', async () => {
  await seed(day5());
  await useStore.getState().deleteGuide(5);
  assert.equal(outbox.some((item) => item.tbl === 'guides' && item.op === 'delete'), false);
});

test('a task deletion removes only that section, keeps the rest, and queues the updated guide', async () => {
  await seed(day5());
  await useStore.getState().deleteGuide(5, 'd05-t1');
  const sections = useStore.getState().guides[5].sections.map((s) => s.id);
  assert.deepEqual(sections, ['intro', 't-d05-t2']);
  assert.deepEqual((await db.guides.get(5)).sections.map((s) => s.id), ['intro', 't-d05-t2']);
  assert.doesNotMatch(useStore.getState().guides[5].raw, /Find leads/);
  assert.deepEqual(outbox.filter((item) => item.tbl === 'guides').map((item) => `${item.op}:${item.rowId}`), ['upsert:5']);
});

test('Day 1 keeps its starter guide: its whole guide is refused and nothing changes', async () => {
  await seed(day1());
  await assert.rejects(useStore.getState().deleteGuide(1), /starter guide/);
  assert.ok(useStore.getState().guides[1]);
  assert.ok(guideRows.get(1));
});

test('Day 1 task sections can still be removed', async () => {
  await seed(day1());
  await useStore.getState().deleteGuide(1, 'd01-t2');
  assert.equal(useStore.getState().guides[1].sections.length, 0);
});

test('a missing guide or a task with no section is refused and nothing changes', async () => {
  await seed(day5());
  await assert.rejects(useStore.getState().deleteGuide(9), /no saved guide/);
  await assert.rejects(useStore.getState().deleteGuide(5, 'd05-t9'), /no saved guide on Day 5/);
  assert.equal(useStore.getState().guides[5].sections.length, 3);
  assert.equal(outbox.length, 0);
});

test('verification: if storage still holds the guide after the delete, the delete is reported as failed', async () => {
  await seed(day5());
  keepGuides = true;
  await assert.rejects(useStore.getState().deleteGuide(5), /still in storage/);
  assert.ok(useStore.getState().guides[5], 'memory still matches storage, so the guide is not shown as deleted');
});

test('verification: a task section still in storage after the delete is reported as failed', async () => {
  await seed(day5());
  // Simulate a storage write that drops the update: the stored row keeps the section.
  const original = db.guides.put;
  db.guides.put = async () => {};
  try {
    await assert.rejects(useStore.getState().deleteGuide(5, 'd05-t1'), /still in storage/);
  } finally {
    db.guides.put = original;
  }
});
