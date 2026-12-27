// Node 24: exercise the store against local in-memory boundaries, not a signed-in account.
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
  '../lib/db': 'export const { db, newId, enqueue } = globalThis.recordPersistenceTest;',
  '../../../../lib/db': 'export const { db, newId, enqueue } = globalThis.recordPersistenceTest;',
  '../../../lib/db': 'export const { db, enqueue } = globalThis.recordPersistenceTest;',
  '../data/guideDay1.md?raw': 'export default "## Day 1";',
};
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(source)) {
      if (Object.hasOwn(mocks, specifier)) return { url: `mock:${specifier}`, shortCircuit: true };
      const pathOnly = specifier.split(/[?#]/, 1)[0];
      if (specifier.startsWith('.') && !/\.[a-z0-9]+$/i.test(pathOnly)) return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith('mock:')) return { format: 'module', source: mocks[url.slice(5)], shortCircuit: true };
    return next(url, context);
  },
});

function localTable(key) {
  const rows = new Map();
  return { rows, get: async (id) => rows.get(id), put: async (row) => rows.set(row[key], row) };
}
const db = { touches: localTable('id'), money: localTable('id'), rituals: localTable('week'), outbox: {} };
const operations = [];
let transactionTables;
db.transaction = async (_mode, ...args) => {
  const fn = args.pop();
  transactionTables = args;
  try { return await fn(); }
  finally { transactionTables = undefined; }
};
globalThis.recordPersistenceTest = {
  db, newId: () => 'mock-id',
  enqueue: async (...args) => {
    assert.ok(transactionTables?.includes(db.outbox), 'record and outbox must be written in the same transaction');
    operations.push(args);
  },
};
const { useStore } = await import('../src/store/useStore.ts');
hook.deregister();
const outreach = { id: 't1', date: '2026-12-22', channel: 'Email', target: 'Sample', sent: true, status: 'sent' };
const money = { id: 'm1', job: 'Sample', platform: 'Direct', gross: 100, status: 'conversation', deliveredDate: null, receivedDate: null };
const ritual = { week: 1, touchesCount: 0, repliesCount: 0, hiresCount: 0, receivedTotal: 0,
  workedMost: 'New notes', wastedMost: '', nextChannelMix: '', updatedAt: 0 };
beforeEach(() => {
  operations.length = 0;
  for (const table of [db.touches, db.money, db.rituals]) table.rows.clear();
  useStore.setState({ touches: [], money: [], rituals: [] });
});

test('the store rejects an invalid outreach date before queuing any write', async () => {
  await assert.rejects(useStore.getState().addTouch({ ...outreach, date: '' }), /outreach date/);
  assert.equal(db.touches.rows.size, 0);
  assert.equal(operations.length, 0);
  await useStore.getState().addTouch(outreach);
  await assert.rejects(useStore.getState().updateTouch('t1', { date: '2026-02-30' }), /outreach date/);
  assert.equal((await db.touches.get('t1')).date, outreach.date);
  assert.equal(operations.length, 1);
});

test('required paid and delivered dates are enforced before local writes or sync', async () => {
  await assert.rejects(useStore.getState().addMoney({ ...money, status: 'received' }), /date/i);
  await useStore.getState().addMoney(money);
  await assert.rejects(useStore.getState().updateMoney('m1', { status: 'delivered' }), /date/i);
  assert.equal((await db.money.get('m1')).status, 'conversation');
  await useStore.getState().updateMoney('m1', { status: 'delivered', deliveredDate: '2026-12-22' });
  assert.equal((await db.money.get('m1')).deliveredDate, '2026-12-22');
  assert.equal(operations.length, 2);
});

test('saving an edited record merges against current storage, not a stale screen snapshot', async () => {
  const current = { ...money, notes: 'Synced note', feePct: 0, net: 100, updatedAt: Date.now() + 60_000 };
  await db.money.put(current);
  useStore.setState({ money: [{ ...current, notes: 'Old note', updatedAt: 5 }] });
  await useStore.getState().updateMoney('m1', { job: 'New title' });
  assert.equal((await db.money.get('m1')).notes, 'Synced note');
  assert.equal((await db.money.get('m1')).updatedAt, current.updatedAt + 1);
});

test('the Sunday review checks its expected revision inside the write transaction', async () => {
  const remote = { ...ritual, workedMost: 'Newer on another device', updatedAt: Date.now() + 60_000 };
  await db.rituals.put(remote);
  assert.equal(await useStore.getState().saveRitual(ritual, null), false);
  assert.equal(await useStore.getState().saveRitual(ritual, 50), false);
  assert.deepEqual(await db.rituals.get(1), remote);
  assert.equal(operations.length, 0);
  assert.equal(await useStore.getState().saveRitual(ritual, remote.updatedAt), true);
  assert.equal((await db.rituals.get(1)).updatedAt, remote.updatedAt + 1);
  assert.equal(operations.length, 1);
});
