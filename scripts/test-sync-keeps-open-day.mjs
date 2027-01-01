// A sync run calls hydrate(). It must not move the day the user has open back to today.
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
  '../lib/db': 'export const { db, newId, enqueue } = globalThis.syncKeepsDayTest;',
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

const table = () => ({ toArray: async () => [], get: async () => undefined, put: async () => {}, bulkPut: async () => {} });
const db = {
  kv: {
    store: new Map(),
    get: async (k) => (globalThis.syncKeepsDayTest.db.kv.store.has(k) ? { key: k, value: globalThis.syncKeepsDayTest.db.kv.store.get(k) } : undefined),
    put: async (row) => { globalThis.syncKeepsDayTest.db.kv.store.set(row.key, row.value); },
  },
  taskCompletion: table(), touches: table(), money: table(), rituals: table(), evidence: table(),
  guides: { ...table(), get: async () => undefined },
  outbox: {},
  transaction: async (_m, ...args) => args.pop()(),
};
globalThis.syncKeepsDayTest = { db, newId: () => 'id', enqueue: async () => {} };
const { useStore } = await import('../src/store/useStore.ts');
hook.deregister();

beforeEach(() => { db.kv.store.clear(); });

test('hydrate on first load opens the override day when one is set', async () => {
  db.kv.store.set('settings', { dayOverride: 9 });
  await useStore.getState().hydrate();
  assert.equal(useStore.getState().selectedDay, 9);
});

test('a later hydrate (sync run) keeps the day the user opened', async () => {
  await useStore.getState().hydrate();
  useStore.getState().selectDay(23);
  await useStore.getState().hydrate();
  assert.equal(useStore.getState().selectedDay, 23);
});

test('an explicit day override still moves the open day when it changes', async () => {
  await useStore.getState().hydrate();
  useStore.getState().selectDay(23);
  await useStore.getState().patchSettings({ dayOverride: 5 });
  assert.equal(useStore.getState().selectedDay, 5);
  await useStore.getState().hydrate();
  assert.equal(useStore.getState().selectedDay, 5);
});
