// Node 24. Exercise the real sync runner with an in-memory database and fake Supabase.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const src = new URL('../src/', import.meta.url).href;
const mocks = {
  './db': 'export const { db, enqueue, newId } = globalThis.syncTest;',
  './supabase': 'export const { assertCloudSyncContextCurrent, CloudSyncError, getCloudSyncContext, getSupabaseConfigurationError, isConfigured } = globalThis.syncTest;',
  './fileQueue': 'export const { autoFilePendingUploads } = globalThis.syncTest;',
  './aiSync': 'export const { applyRemoteChats, localChatTriples } = globalThis.syncTest;',
  '../data/guideDay1.md?raw': 'export default "Bundled starter";',
};
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(src)) {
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

function table(field) {
  const rows = new Map();
  return {
    rows,
    put: async (row) => rows.set(row[field], row), get: async (id) => rows.get(id), delete: async (id) => rows.delete(id),
    filter: (fn) => ({ toArray: async () => [...rows.values()].filter(fn) }), toArray: async () => [...rows.values()],
    update: async (id, patch) => { if (rows.has(id)) rows.set(id, { ...rows.get(id), ...patch }); },
  };
}
const db = {
  kv: table('key'), evidence: table('id'), blobs: table('id'), outbox: table('seq'),
  taskCompletion: table('taskId'), touches: table('id'), money: table('id'), rituals: table('week'), guides: table('dayN'),
};
const localTables = Object.values(db);
db.transaction = async (_mode, ...args) => args.pop()();
const remote = new Map();
const rowsFor = (name) => {
  if (!remote.has(name)) remote.set(name, new Map());
  return remote.get(name);
};
const ts = (n) => new Date(n).toISOString();
let online, seq, failUpload, failRead, failWrite, connection, signedIn, uploads, writes, filed;
const client = {
  from(name) {
    return {
      select() {
        let owner;
        const select = {
          eq: (_column, value) => { owner = value; return select; }, order: () => select,
          limit: async () => ({ data: [], error: failRead === name ? { code: 'PGRST205' } : null }),
          range: async (from, to) => ({ data: [...rowsFor(name).values()].filter((row) => row.user_id === owner).slice(from, to + 1), error: failRead === name ? { code: 'PGRST205' } : null }),
        };
        return select;
      },
      async upsert(row, { onConflict }) {
        writes.push([name, row, onConflict]);
        assert.equal(row.user_id, 'account');
        if (failWrite === name) return { error: { message: 'denied' } };
        const rowId = onConflict.split(',').map((field) => row[field]).join(' ');
        const existing = rowsFor(name).get(rowId);
        if (!existing || row.updated_at > existing.updated_at) rowsFor(name).set(rowId, row);
        return { error: null };
      },
    };
  },
  async rpc(name, args) {
    assert.equal(name, 'sc_delete_row');
    writes.push([name, args]);
    rowsFor(args.p_table).delete(args.p_id);
    rowsFor('sync_tombstones').set(args.p_id, { user_id: 'account', table_name: args.p_table, row_id: args.p_id, updated_at: args.p_updated_at });
    return { error: null };
  },
  storage: { from(bucket) {
    assert.equal(bucket, 'evidence');
    return { async upload(path, blob) {
      uploads.push([path, await blob.text()]);
      return { error: failUpload ? { message: 'offline' } : null };
    } };
  } },
};

class CloudSyncError extends Error {}
globalThis.syncTest = {
  db, CloudSyncError,
  enqueue: async (tbl, op, rowId, payload) => db.outbox.put({ seq: ++seq, tbl, op, rowId, payload: JSON.stringify(payload), updatedAt: 4000 + seq, synced: false }),
  newId: () => 'object-1', isConfigured: () => true, getSupabaseConfigurationError: () => null,
  getCloudSyncContext: async () => signedIn ? connection : null,
  assertCloudSyncContextCurrent: (ctx) => { if (ctx !== connection) throw new CloudSyncError('Cloud account changed.'); },
  autoFilePendingUploads: async (map) => { filed.push([map, await db.evidence.toArray()]); return null; },
  applyRemoteChats: () => {}, localChatTriples: () => [],
};
const { invalidateSync, runSync } = await import('../src/lib/sync.ts');
const { evidenceObjectPath, toCloudRecord } = await import('../src/lib/syncRecords.ts');
hook.deregister();

const fixture = { id: 'd01-t4-e1', dayN: 1, taskId: 'd01-t4', slotId: 'd01-t4-e1',
  filename: '2026-12-21_d01_proof.pdf', targetPath: '02-proof/2026-12-21_d01_proof.pdf', storagePath: null,
  size: 5, mime: 'application/pdf', mode: 'queue', filed: false, createdAt: 1000, updatedAt: 1000 };
async function queueFile() {
  await db.evidence.put(fixture);
  await db.blobs.put({ id: fixture.id, updatedAt: fixture.updatedAt, data: new Blob(['proof']) });
  await globalThis.syncTest.enqueue('evidence', 'upsert', fixture.id, fixture);
}

beforeEach(() => {
  invalidateSync();
  for (const tbl of localTables) tbl.rows.clear();
  remote.clear();
  online = true; seq = 0; failUpload = false; failRead = ''; failWrite = ''; signedIn = true;
  connection = { client, uid: 'account', scope: 'project/account' };
  uploads = []; writes = []; filed = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { get onLine() { return online; } } });
});

test('validation uses the real boolean values and uploads an offline blob before its metadata', async () => {
  online = false;
  await queueFile();
  const offline = await runSync();
  assert.equal(offline.state, 'offline');
  assert.equal(offline.pending, 1);
  assert.deepEqual(uploads, []);
  online = true;
  const result = await runSync();
  assert.equal(result.state, 'ok');
  assert.equal(result.pending, 0);
  assert.equal(result.uploaded, 1);
  assert.equal(uploads[0][0], 'account/1/d01-t4-e1/object-1/2026-12-21_d01_proof.pdf');
  assert.equal(writes[0][1].storage_path, uploads[0][0]);
  assert.equal(writes[0][2], 'user_id,id');
  assert.equal((await db.evidence.get(fixture.id)).updatedAt, 1000);
});

test('failed uploads keep the file and retry the same object without marking it synced', async () => {
  await queueFile();
  failUpload = true;
  const failed = await runSync();
  assert.equal(failed.state, 'error');
  assert.match(failed.message, /file upload/i);
  assert.equal(failed.pending, 1);
  assert.equal(failed.lastSuccess, null);
  assert.equal(writes.length, 0);
  assert.ok(await db.blobs.get(fixture.id));
  failUpload = false;
  assert.equal((await runSync()).state, 'ok');
  assert.equal(uploads[0][0], uploads[1][0]);
});

test('a failed metadata write can retry without uploading the same file again', async () => {
  await queueFile();
  failWrite = 'evidence';
  const failed = await runSync();
  assert.equal(failed.state, 'error');
  assert.equal(failed.pending, 1);
  assert.equal(uploads.length, 1);
  failWrite = '';
  assert.equal((await runSync()).state, 'ok');
  assert.equal(uploads.length, 1);
});

test('another device pulls the uploaded version and keeps its own folder names', async () => {
  const storage_path = 'account/1/d01-t4-e1/object-1/proof.pdf';
  rowsFor('evidence').set(fixture.id, { ...toCloudRecord('evidence', { ...fixture, storagePath: storage_path }, 0), user_id: 'account' });
  rowsFor('evidence').set('other', { user_id: 'other', id: 'other' });
  rowsFor('settings').set('account', { user_id: 'account', scenario: 'C', folder_map: { '02-proof': 'Other folder' }, updated_at: ts(2000) });
  await db.kv.put({ key: 'settings', value: { scenario: 'A', folderMap: { '02-proof': 'My local proof' } } });
  assert.equal((await runSync()).state, 'ok');
  assert.equal(filed[0][1][0].storagePath, storage_path);
  assert.equal(filed[0][1].length, 1);
  assert.equal(filed[0][0]['02-proof'], 'My local proof');
  assert.equal((await db.kv.get('settings')).value.scenario, 'C');
});

test('a metadata-only restore can recover an existing cloud file without seeding an empty upload', async () => {
  await db.evidence.put(fixture);
  const storagePath = 'account/1/d01-t4-e1/object-1/proof.pdf';
  rowsFor('evidence').set(fixture.id, { ...toCloudRecord('evidence', { ...fixture, storagePath }, 0), user_id: 'account' });
  const report = await runSync();
  assert.equal(report.state, 'ok');
  assert.equal(report.pending, 0);
  assert.equal(uploads.length, 0);
  assert.equal(writes.length, 0);
  assert.equal((await db.evidence.get(fixture.id)).storagePath, storagePath);
});

test('missing migration does not send queued data or show sync as successful', async () => {
  await queueFile();
  failRead = 'sync_tombstones';
  const report = await runSync();
  assert.equal(report.state, 'error');
  assert.match(report.message, /migration/);
  assert.equal(report.pending, 1);
  assert.equal(uploads.length, 0);
  assert.equal(writes.length, 0);
});

test('signed-out sync never uploads and an older tombstone cannot erase a newer local edit', async () => {
  await queueFile();
  signedIn = false;
  assert.equal((await runSync()).state, 'signed-out');
  assert.equal(uploads.length, 0);
  signedIn = true;
  const id = 'job-1';
  await db.money.put({ id, updatedAt: 5000, feePct: 10 });
  rowsFor('sync_tombstones').set(id, { user_id: 'account', table_name: 'money', row_id: id, updated_at: ts(4500) });
  assert.equal((await runSync()).state, 'ok');
  assert.equal((await db.money.get(id)).updatedAt, 5000);
  rowsFor('sync_tombstones').set(id, { user_id: 'account', table_name: 'money', row_id: id, updated_at: ts(6000) });
  await runSync();
  assert.equal(await db.money.get(id), undefined);
});

test('the bundled guide from an older install cannot replace a customized cloud guide', async () => {
  await db.guides.put({ dayN: 1, raw: 'Bundled starter', title: 'Day 1', sections: [], updatedAt: 8000 });
  rowsFor('guides').set('account 1', { user_id: 'account', day_n: 1, raw: 'My custom guide', title: 'Day 1', sections: [], updated_at: ts(3000) });
  assert.equal((await runSync()).state, 'ok');
  assert.equal(writes.find(([name]) => name === 'guides')[1].updated_at, ts(0));
  assert.equal((await db.guides.get(1)).raw, 'My custom guide');
});

test('money, completion, and settings payloads match the schema and omit local folder settings', () => {
  assert.deepEqual(toCloudRecord('money', { feePct: 10, receivedDate: '2026-12-22', localOnly: true, updatedAt: 1000 }, 2000), {
    fee_pct: 10, received_date: '2026-12-22', updated_at: ts(1000),
  });
  assert.equal(toCloudRecord('taskCompletion', { done: true, doneAt: 1000 }, 2500).done_at, ts(1000));
  assert.deepEqual(toCloudRecord('settings', { folderMap: {}, rootName: 'private', muted: true }, 2500), { muted: true, updated_at: ts(2500) });
  assert.equal(evidenceObjectPath('account', { dayN: 1, slotId: '../proof', filename: '../file.pdf' }, 'x'), 'account/1/_proof/x/_file.pdf');
});
