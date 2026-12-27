import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrateSprintDatabaseV1ToV2, registerSprintDatabaseSchema } from '../src/lib/dbMigrations.mjs';

function makeTable(key, rows) {
  const data = new Map(rows.map((row) => [row[key], structuredClone(row)]));
  return {
    data,
    toArray: async () => [...data.values()],
    get: async (id) => data.get(id),
    update: async (id, patch) => {
      const current = data.get(id);
      if (!current) return 0;
      data.set(id, { ...current, ...patch });
      return 1;
    },
  };
}

test('the schema keeps the original stores and applies only the version-2 index changes', () => {
  const versions = [];
  const fakeDatabase = {
    version(number) {
      const version = { number, stores: null, upgrade: null };
      versions.push(version);
      return {
        stores(schema) {
          version.stores = schema;
          return {
            upgrade(migration) { version.upgrade = migration; return this; },
          };
        },
      };
    },
  };

  registerSprintDatabaseSchema(fakeDatabase);

  assert.deepEqual(versions.map(({ number }) => number), [1, 2]);
  assert.deepEqual(Object.keys(versions[0].stores).sort(), [
    'blobs', 'evidence', 'guides', 'kv', 'money', 'outbox', 'rituals', 'taskCompletion', 'touches',
  ]);
  assert.equal(versions[0].stores.evidence, 'id, dayN, filed, updatedAt');
  assert.equal(versions[0].stores.outbox, '++seq, synced, updatedAt');
  assert.equal(versions[1].stores.evidence, 'id, dayN, updatedAt');
  assert.equal(versions[1].stores.outbox, '++seq, updatedAt');
  assert.equal(versions[1].upgrade, migrateSprintDatabaseV1ToV2);
});

test('the v1-to-v2 upgrade repairs only matching queued evidence blobs and preserves every row', async () => {
  const evidenceRows = [
    { id: 'pending', mode: 'queue', storagePath: null, size: 4, updatedAt: 200 },
    { id: 'already-versioned', mode: 'queue', storagePath: null, size: 4, updatedAt: 210 },
    { id: 'stale-size', mode: 'queue', storagePath: null, size: 5, updatedAt: 220 },
    { id: 'uploaded', mode: 'folder', storagePath: 'user/proof.jpg', size: 4, updatedAt: 230 },
    { id: 'download', mode: 'download', storagePath: null, size: 4, updatedAt: 240 },
  ];
  const blobs = [
    { id: 'pending', data: new Blob(['1234']) },
    { id: 'already-versioned', data: new Blob(['1234']), updatedAt: 150 },
    { id: 'stale-size', data: new Blob(['1234']) },
    { id: 'uploaded', data: new Blob(['1234']) },
    { id: 'download', data: new Blob(['1234']) },
    { id: 'orphan', data: new Blob(['orphan']) },
  ];
  const evidence = makeTable('id', evidenceRows);
  const blobTable = makeTable('id', blobs);
  await migrateSprintDatabaseV1ToV2({
    table(name) {
      if (name === 'evidence') return evidence;
      if (name === 'blobs') return blobTable;
      throw new Error(`Unexpected table: ${name}`);
    },
  });

  assert.equal(blobTable.data.get('pending').updatedAt, 200);
  assert.equal(blobTable.data.get('already-versioned').updatedAt, 150);
  assert.equal(blobTable.data.get('stale-size').updatedAt, undefined);
  assert.equal(blobTable.data.get('uploaded').updatedAt, undefined);
  assert.equal(blobTable.data.get('download').updatedAt, undefined);
  assert.equal(blobTable.data.get('orphan').updatedAt, undefined);
  assert.equal(blobTable.data.size, blobs.length, 'no evidence bytes are deleted');
  assert.equal(evidence.data.size, evidenceRows.length, 'no evidence metadata is deleted');
  assert.deepEqual(evidence.data.get('pending'), evidenceRows[0]);
  assert.equal(await blobTable.data.get('pending').data.text(), '1234');
});
