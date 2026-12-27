// Node 24. Exercise the backup format and offline restore/export with synthetic data.
process.env.TZ = 'Africa/Lagos';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { beforeEach, test } from 'node:test';

const src = new URL('../src/', import.meta.url).href;
const stubs = {
  './db': 'export const { db, enqueue } = globalThis.backupTest;',
  '../store/useStore': 'export const useStore = { getState: () => globalThis.backupTest };',
  './supabase': 'export const getCloudSyncContext = () => { throw new Error("Unexpected cloud use"); }; export const assertCloudSyncContextCurrent = () => {};',
  '../data/guideDay1.md?raw': 'export default "Starter guide";',
  '@capacitor/core': 'export const Capacitor = { isNativePlatform: () => globalThis.backupTest.native };',
  '@capacitor/filesystem': 'export const Directory = { Documents: "Documents", Cache: "Cache" }; export const Encoding = { UTF8: "utf8" }; export const { Filesystem } = globalThis.backupTest;',
  '@capacitor/share': 'export const { Share } = globalThis.backupTest;',
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(src)) {
      if (Object.hasOwn(stubs, specifier)) return { url: `mock:${specifier}`, shortCircuit: true };
      if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith('mock:')) return { format: 'module', source: stubs[url.slice(5)], shortCircuit: true };
    return next(url, context);
  },
});

function table(key) {
  let data = new Map();
  return {
    get: async (id) => data.get(id), put: async (row) => data.set(row[key], row), delete: async (id) => data.delete(id),
    toArray: async () => [...data.values()], bulkGet: async (ids) => ids.map((id) => data.get(id)),
    snapshot: () => new Map(data), restore: (snapshot) => { data = snapshot; },
  };
}
const db = Object.fromEntries(Object.entries({ taskCompletion: 'taskId', touches: 'id', money: 'id', rituals: 'week', evidence: 'id', guides: 'dayN', blobs: 'id', kv: 'key', outbox: 'seq' })
  .map(([name, key]) => [name, table(key)]));
const tables = Object.values(db);
db.transaction = async (_mode, target, fn) => {
  const tables = Array.isArray(target) ? target : [target];
  const snapshots = tables.map((t) => t.snapshot());
  try { return await fn(); } catch (err) { tables.forEach((t, i) => t.restore(snapshots[i])); throw err; }
};
let seq, writes, sharingError, writeError, hydrateCount, messages;
const memory = new Map();
globalThis.localStorage = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
globalThis.backupTest = {
  db, native: true,
  enqueue: async (tbl, op, rowId, payload) => db.outbox.put({ seq: ++seq, tbl, op, rowId, payload, updatedAt: Date.now() }),
  hydrate: async () => { hydrateCount++; },
  toast: (text) => messages.push(text),
  Filesystem: {
    writeFile: async (options) => { if (writeError) throw writeError; writes.push(options); },
    getUri: async ({ path }) => ({ uri: `file:///${path}` }), readdir: async () => ({ files: [] }),
  },
  Share: { share: async (opts) => { assert.equal(opts.files.length, 1); if (sharingError) throw sharingError; } },
};
const { parseBackup, buildBackup, MAX_BACKUP_BYTES, isNewer } = await import('../src/lib/backupFormat.ts');
const { saveAiStore, loadAiStore, MAX_CHATS } = await import('../src/lib/aiChat.ts');
const { localIso } = await import('../src/lib/compute.ts');
const { exportBackup, autoBackup, backupNow, importBackup, lastBackupAt, lastAutoBackupIssue } = await import('../src/lib/backup.ts');
hooks.deregister();

const empty = { taskCompletion: [], touches: [], money: [], rituals: [], evidence: [], guides: [] };
const row = (id, updatedAt = 500, size = 3) => ({
  id, slotId: id, dayN: 1, taskId: 'task', updatedAt, createdAt: updatedAt, filename: 'proof.jpg', size, mime: 'image/jpeg',
  targetPath: 'Private folder/02-proof/proof.jpg', filed: true, mode: 'folder', storagePath: 'test-id/proof.jpg',
});
const chat = (id, updatedAt = 100, text = 'Test transcript') => ({
  id, title: 'Test chat', createdAt: 1, updatedAt,
  messages: [{ id: `msg-${id}`, role: 'user', ts: 1, text, images: ['data:image/jpeg;base64,ZmlsZQ=='], docs: [{ name: 'private', text: 'attached doc' }], planId: 'pending-tool', apiKey: 'test-key' }],
});
const guide = { dayN: 1, title: 'DAY 1', raw: 'user content', sections: [{ id: 'one', title: 'One', body: 'Synthetic text', apiKey: 'fake-key' }], updatedAt: 600 };
const versionOne = (tables, settings) => JSON.stringify({ app: 'sprint-command', version: 1, tables, settings });
const file = (data) => new Blob([data], { type: 'image/jpeg' });
function localChats(...chats) { saveAiStore({ chats, activeId: chats[0].id }); }
async function attach(evidence, bytes, updatedAt = evidence.updatedAt) {
  await db.evidence.put(evidence);
  await db.blobs.put({ id: evidence.id, updatedAt, data: file(bytes), objectId: 'test-object-id' });
}
beforeEach(() => {
  tables.forEach((t) => t.restore(new Map()));
  memory.clear();
  seq = 0;
  writes = [];
  messages = [];
  hydrateCount = 0;
  writeError = sharingError = undefined;
  globalThis.localStorage.setItem = (key, value) => memory.set(key, value);
});

test('version-2 round trip, strict revisions, legacy metadata and local date', () => {
  const current = buildBackup({ ...empty, guides: [guide], evidence: [row('proof')] }, { clearance: true }, new Date('2027-01-05T10:00:00Z'));
  const back = parseBackup(JSON.stringify(current));
  assert.equal(back.ok, true);
  assert.equal(back.backup.version, 2);
  assert.equal(back.backup.tables.guides[0].dayN, 1);
  assert.equal(back.backup.settings.clearance, true);
  assert.equal(back.backup.exportedAt, '2027-01-05T10:00:00.000Z');
  assert.equal(back.backup.tables.evidence[0].filed, false);
  assert.equal(back.backup.tables.evidence[0].targetPath, '02-proof/proof.jpg');
  assert.equal(parseBackup(versionOne({})).backup.tables.money.length, 0);
  assert.equal(isNewer(undefined, 5), true);
  assert.equal(isNewer(5, 6), true);
  assert.equal(isNewer(5, 5), false);
  assert.equal(isNewer(6, 5), false);
  assert.equal(localIso(new Date('2027-01-04T23:30:00Z')), '2027-01-05');
});

test('bad signatures, versions, row keys and oversize JSON are rejected', () => {
  for (const value of ['nope', JSON.stringify({ app: 'other', version: 1, tables: {} }), versionOne({ touches: [{ updatedAt: 1 }] }),
    versionOne({ money: [{ id: 'a' }] }), versionOne({ rituals: [{ week: '1', updatedAt: 1 }] }), versionOne({ money: null }),
    JSON.stringify({ app: 'sprint-command', version: 99, tables: {} }), JSON.stringify({ app: 'sprint-command', version: 0, tables: {} }),
    'x'.repeat(MAX_BACKUP_BYTES + 1)]) assert.equal(parseBackup(value).ok, false);
});

test('only matching local evidence revisions and chat text enter v2; sharing does not mark confirmed backup', async () => {
  await attach(row('ok'), 'yes');
  await attach(row('stale'), 'old', 499);
  await attach(row('wrong-size'), 'bad size');
  await db.evidence.put(row('cloud-only'));
  await db.evidence.put(row('empty-file', 700, 0));
  await db.blobs.put({ id: 'empty-file', updatedAt: 700, data: file('') });
  await db.guides.put(guide);
  await db.kv.put({ key: 'settings', value: { clearance: true, groqKey: 'test-credential', folderHandle: { name: 'hidden folder' }, folderMap: { '02-proof': 'Proof', secret: 'hidden map' } } });
  await db.kv.put({ key: 'supabase', value: 'hidden access key' });
  localChats(chat('chat'));
  await backupNow();
  assert.match(messages[0], /confirm it was saved.*3 evidence record/);
  assert.equal(await lastBackupAt(), null);
  assert.equal(writes[0].directory, 'Cache');
  const exported = writes[0].data;
  assert.doesNotMatch(exported, /test-credential|hidden |fake-key|test-key|test-id|test-object-id|Private folder|pending-tool|data:image|attached doc/);
  const { backup } = parseBackup(exported);
  assert.deepEqual(backup.attachments.map((a) => [a.id, a.base64]), [['ok', 'eWVz'], ['empty-file', '']]);
  assert.equal(backup.chats[0].messages[0].text, 'Test transcript');
  assert.equal(backup.chats[0].messages[0].hadImages, true);

  tables.forEach((table) => table.restore(new Map()));
  memory.clear();
  const restored = await importBackup(exported);
  assert.equal(restored.restoredFiles, 2);
  assert.equal(restored.missingFiles, 3);
  assert.equal(restored.chatsImported, 1);
  assert.equal((await db.evidence.get('ok')).filed, false);
  assert.equal((await db.evidence.get('ok')).storagePath, null);
  assert.equal((await db.blobs.get('ok')).updatedAt, (await db.evidence.get('ok')).updatedAt);
  assert.equal(await (await db.blobs.get('ok')).data.text(), 'yes');
  assert.equal(await db.blobs.get('wrong-size'), undefined);
  assert.equal((await db.outbox.toArray()).filter((r) => r.tbl === 'evidence').length, 2);
  assert.equal((await db.outbox.toArray()).filter((r) => r.tbl === 'aiChats').length, 1);
});

test('merge preserves newer local rows, settings, chats and deletes; equal evidence can regain bytes', async () => {
  await attach(row('same'), 'yes');
  await attach(row('newer'), 'old');
  await db.guides.put(guide);
  await db.kv.put({ key: 'settings', value: { clearance: true, muted: true } });
  await db.kv.put({ key: 'syncSettingsAt', value: 100 });
  localChats(chat('chat', 200), chat('deleted'));
  assert.equal(await exportBackup(), 'shared');
  const exported = writes[0].data;
  await db.blobs.delete('same');
  await attach(row('newer', 800), 'new');
  await db.guides.put({ ...guide, raw: 'new guide', updatedAt: 900 });
  await db.kv.put({ key: 'settings', value: { clearance: false, muted: false } });
  await db.kv.put({ key: 'syncSettingsAt', value: 300 });
  localChats(chat('chat', 400, 'New text'));
  await globalThis.backupTest.enqueue('aiChats', 'delete', 'deleted', {});
  const result = await importBackup(exported);
  assert.equal(result.restoredFiles, 1);
  assert.equal(result.chatsImported, 0);
  assert.equal(result.chatsSkipped, 2);
  assert.equal(await (await db.blobs.get('same')).data.text(), 'yes');
  assert.equal(await (await db.blobs.get('newer')).data.text(), 'new');
  assert.equal((await db.guides.get(1)).raw, 'new guide');
  assert.equal((await db.kv.get('settings')).value.clearance, false);
  assert.equal(loadAiStore().chats[0].messages[0].text, 'New text');
});

test('version-1 import keeps existing preferences, never restores cloud paths or claims evidence bytes', async () => {
  await db.kv.put({ key: 'settings', value: { clearance: false } });
  const imported = await importBackup(versionOne({ evidence: [row('legacy')], guides: [guide] }, { clearance: true, scenario: 'C', apiKey: 'fake' }));
  assert.equal(imported.ok, true);
  assert.equal(imported.imported, 2);
  assert.equal(imported.missingFiles, 1);
  assert.deepEqual((await db.kv.get('settings')).value, { clearance: false, scenario: 'C' });
  const evidence = await db.evidence.get('legacy');
  assert.equal(evidence.storagePath, null);
  assert.equal(evidence.filed, false);
  assert.equal(await db.blobs.get('legacy'), undefined);
  assert.equal((await db.outbox.toArray()).some((row) => row.tbl === 'evidence'), false);
});

test('size, revision and digest corruption cannot partially restore a backup', async () => {
  await attach(row('okay'), 'abc');
  await exportBackup();
  const source = writes[0].data;
  tables.forEach((table) => table.restore(new Map()));
  for (const mutation of [(a) => { a.updatedAt++; }, (a) => { a.size++; }, (a) => { a.base64 = 'ZGVm'; }, (a) => { a.base64 = 'ab=='; }]) {
    const corrupted = JSON.parse(source);
    mutation(corrupted.attachments[0]);
    assert.equal((await importBackup(JSON.stringify(corrupted))).ok, false);
    assert.deepEqual(await db.evidence.toArray(), []);
    assert.deepEqual(await db.blobs.toArray(), []);
    assert.equal(hydrateCount, 0);
  }
});

test('chat import does not evict local chats or claim a write refused by localStorage', async () => {
  const encoded = JSON.stringify(buildBackup(empty, null, new Date(), { attachments: [], settingsUpdatedAt: null, chats: [chat('imported', 200)] }));
  localChats(...Array.from({ length: MAX_CHATS }, (_, i) => chat(`local-${i}`)));
  assert.equal((await importBackup(encoded)).chatsImported, 0);
  assert.equal(loadAiStore().chats.length, MAX_CHATS);
  memory.clear();
  globalThis.localStorage.setItem = () => { throw new Error('Mock quota'); };
  const refused = await importBackup(encoded);
  assert.equal(refused.chatsImported, 0);
  assert.equal(refused.chatsSkipped, 1);
  assert.equal((await db.outbox.toArray()).some((r) => r.tbl === 'aiChats'), false);
});

for (const asset of ['guide', 'chat', 'evidence']) test(`automatic backup includes ${asset}-only work`, async () => {
  if (asset === 'guide') await db.guides.put(guide);
  else if (asset === 'chat') localChats(chat('chat'));
  else await attach(row('mock'), 'yes');
  await autoBackup();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].directory, 'Documents');
  const { backup } = parseBackup(writes[0].data);
  assert.equal(asset === 'guide' ? backup.tables.guides.length : asset === 'chat' ? backup.chats.length : backup.attachments.length, 1);
  assert.ok(await lastBackupAt());
  await autoBackup();
  assert.equal(writes.length, 1);
});

test('empty and failed automatic backups do not mark a backup; a later attempt can succeed', async () => {
  await db.guides.put({ ...guide, raw: 'Starter guide' });
  await autoBackup();
  assert.equal(writes.length, 0);
  assert.equal(await lastBackupAt(), null);
  await attach(row('mock'), 'yes');
  writeError = new Error('No storage');
  await autoBackup();
  assert.equal(await lastBackupAt(), null);
  assert.match(await lastAutoBackupIssue(), /could not be written/);
  writeError = undefined;
  await autoBackup();
  assert.equal(writes.length, 1);
  assert.equal(await lastAutoBackupIssue(), null);
});

test('cancelled native sharing and real handoff errors differ', async () => {
  sharingError = { message: 'Share canceled' };
  assert.equal(await exportBackup(), 'cancelled');
  assert.equal(await lastBackupAt(), null);
  sharingError = new Error('Unable to cancel an Android scheduler job');
  await assert.rejects(exportBackup(), /scheduler job/);
  assert.equal(await lastBackupAt(), null);
});
