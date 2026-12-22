// Node 24. Mock the browser, database boundary and Storage; no account or network.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { beforeEach, test } from 'node:test';

const src = new URL('../src/', import.meta.url).href;
const stubs = {
  './db': 'export const { db, enqueue } = globalThis.folderTest;',
  './supabase': 'export const { getCloudSyncContext, assertCloudSyncContextCurrent } = globalThis.folderTest;',
  '@capacitor/core': 'export const Capacitor = { isNativePlatform: () => false };',
};
const hook = registerHooks({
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
    get: async (id) => data.get(id), put: async (row) => data.set(row[key], row),
    delete: async (id) => data.delete(id), toArray: async () => [...data.values()],
    bulkGet: async (ids) => ids.map((id) => data.get(id)),
    snapshot: () => new Map(data), restore: (old) => { data = old; },
  };
}
const db = { kv: table('key'), evidence: table('id'), blobs: table('id'), outbox: table('seq') };
const tables = Object.values(db);
db.transaction = async (_mode, ...args) => {
  const fn = args.pop();
  const snapshots = args.map((t) => t.snapshot());
  try { return await fn(); }
  catch (err) { args.forEach((t, i) => t.restore(snapshots[i])); throw err; }
};
let seq, failEnqueue, cloudCalls, mockCloud;
globalThis.folderTest = {
  db,
  enqueue: async (tbl, op, rowId, payload) => {
    if (failEnqueue) throw new Error('outbox failure');
    await db.outbox.put({ seq: ++seq, tbl, op, rowId, payload });
  },
  getCloudSyncContext: async () => {
    cloudCalls++;
    if (!mockCloud) throw new Error('Unexpected cloud access');
    return mockCloud;
  },
  assertCloudSyncContextCurrent: (ctx) => { if (ctx !== mockCloud) throw new Error('Cloud account changed'); },
};

const { DAYS } = await import('../src/data/days.ts');
const { FOLDER_KEYS } = await import('../src/data/planConstants.ts');
const { resolveFolderMap, parseTargetPath, evidenceFilename } = await import('../src/lib/folderPaths.ts');
const { folderStatus, linkFolder, writeToFolder, unlinkFolder, requestFolderPermission, setAutoFiling } = await import('../src/lib/folder.ts');
const { saveEvidence, filePendingUploads, filedPathsFor, autoFilePendingUploads } = await import('../src/lib/fileQueue.ts');
hook.deregister();

const missing = () => new DOMException('not found', 'NotFoundError');
const mismatched = () => new DOMException('wrong type', 'TypeMismatchError');
function folder(name) {
  return {
    name, kind: 'directory', folders: new Map(), files: new Map(), permission: 'granted',
    async queryPermission() { return this.permission; },
    async requestPermission() { return this.permission = 'granted'; },
    async isSameEntry(other) { return this === other; },
    async getDirectoryHandle(key, { create } = {}) {
      if (this.files.has(key)) throw mismatched();
      if (!this.folders.has(key) && create) this.folders.set(key, folder(key));
      if (!this.folders.has(key)) throw missing();
      return this.folders.get(key);
    },
    async getFileHandle(key, { create } = {}) {
      if (this.folders.has(key)) throw mismatched();
      if (!this.files.has(key) && create) {
        const handle = {
          kind: 'file', data: new Blob(), touched: 0, writes: 0,
          async getFile() { return new File([this.data], key, { lastModified: this.touched }); },
          async createWritable(options) {
            assert.equal(options.mode, 'exclusive');
            let staged;
            return {
              write: async (blob) => { staged = blob; },
              close: async () => { this.data = staged; this.touched++; this.writes++; },
              abort: async () => { staged = undefined; },
            };
          },
        };
        this.files.set(key, handle);
      }
      if (!this.files.has(key)) throw missing();
      return this.files.get(key);
    },
  };
}

const jpeg = (bytes) => new File([bytes], 'photo.jpeg', { type: 'image/jpeg' });
const day = DAYS.find((d) => d.tasks.some((t) => t.evidence?.some((s) => s.folder === '04-money')));
const task = day.tasks.find((t) => t.evidence?.some((s) => s.folder === '04-money'));
const slot = task.evidence.find((s) => s.folder === '04-money');
const ctx = {
  dayN: day.n, date: day.date, taskId: task.id, slotId: slot.id, folder: slot.folder, slug: slot.slug,
  accept: 'image/*', folderMap: {}, rootName: 'sprint',
};
let root;
beforeEach(() => {
  for (const t of tables) t.restore(new Map());
  seq = 0;
  cloudCalls = 0;
  mockCloud = null;
  failEnqueue = false;
  root = folder('My Sprint');
  globalThis.window = Object.assign(new EventTarget(), { showDirectoryPicker: async () => root });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
});

test('six names, selected root, permissions and unsafe names', async () => {
  assert.equal((await folderStatus()).permission, 'unlinked');
  for (const invalid of ['..', '.', '/absolute', 'a/b', 'a\\b', 'NUL', 'name:', 'trailing ', '']) {
    assert.throws(() => resolveFolderMap({ '04-money': invalid }));
  }
  assert.throws(() => resolveFolderMap({ '04-money': '01-ADMIN' }), /distinct/);
  assert.throws(() => parseTargetPath('sprint/04-money/filename.png'));
  await assert.rejects(linkFolder({ '04-money': '../bad' }));
  assert.equal(root.folders.size, 0);
  await linkFolder({ '04-money': 'Receipts 2027' });
  assert.deepEqual([...root.folders.keys()], FOLDER_KEYS.map((key) => key === '04-money' ? 'Receipts 2027' : key));
  const id = (await folderStatus()).destinationId;
  assert.equal((await folderStatus()).name, 'My Sprint');
  root.permission = 'prompt';
  assert.equal((await folderStatus()).permission, 'prompt');
  assert.equal(await requestFolderPermission(), true);
  assert.equal((await folderStatus()).permission, 'granted');
  await linkFolder({});
  assert.equal((await folderStatus()).destinationId, id);
  await setAutoFiling(true);
  await unlinkFolder();
  assert.equal((await folderStatus()).name, null);
  assert.equal((await folderStatus()).permission, 'unlinked');
  await linkFolder({});
  assert.equal((await folderStatus()).destinationId, id);
  assert.equal((await folderStatus()).autoFile, false);
});

test('actual extensions; offline attach commits exactly one metadata, blob and queue item', async () => {
  assert.equal(evidenceFilename('2026-12-25', 5, 'Video proof', new File(['x'], 'clip.mov', { type: 'video/quicktime' })), '2026-12-25_d05_video-proof.mov');
  assert.equal(evidenceFilename('2026-12-25', 5, 'Photo', new File(['x'], 'picture.exe', { type: 'image/webp' })), '2026-12-25_d05_photo.webp');
  assert.equal(evidenceFilename('2026-12-25', 5, 'Notes', new File(['x'], 'data.csv', { type: 'text/plain' })), '2026-12-25_d05_notes.csv');
  const evidence = await saveEvidence(ctx, jpeg('offline'));
  assert.equal(evidence.filed, false);
  assert.equal(evidence.filename, `${day.date}_d${String(day.n).padStart(2, '0')}_${slot.slug}.jpeg`);
  assert.equal(await (await db.blobs.get(evidence.id)).data.text(), 'offline');
  assert.equal((await db.blobs.get(evidence.id)).updatedAt, evidence.updatedAt);
  assert.equal((await db.evidence.get(evidence.id)).targetPath, `04-money/${evidence.filename}`);
  assert.equal((await db.outbox.toArray()).length, 1);
  assert.equal(cloudCalls, 0);
  failEnqueue = true;
  await assert.rejects(saveEvidence(ctx, jpeg('replacement')), /outbox failure/);
  assert.equal(await (await db.blobs.get(evidence.id)).data.text(), 'offline');
  assert.equal((await db.evidence.get(evidence.id)).updatedAt, evidence.updatedAt);
});

test('direct filing is relative to the root and retained for sync; collisions are non-destructive', async () => {
  const folderMap = { '04-money': 'Receipts' };
  await linkFolder(folderMap);
  const result = await saveEvidence({ ...ctx, folderMap }, jpeg('first'));
  assert.equal(result.filed, true);
  assert.equal(result.targetPath, `Receipts/${result.filename}`);
  const current = await db.evidence.get(result.id);
  assert.equal(current.filed, false);
  assert.equal((await db.outbox.toArray()).length, 1);
  assert.ok(await db.blobs.get(result.id));
  const id = (await folderStatus()).destinationId;
  assert.deepEqual(await filedPathsFor([current], id), { [result.id]: result.targetPath });
  assert.ok(!root.folders.has(ctx.rootName) && !root.folders.has(root.name));
  const actual = root.folders.get('Receipts').files.get(result.filename);
  assert.equal(actual.writes, 1);
  assert.equal((await writeToFolder(id, result.targetPath, jpeg('first'))).ok, true);
  const collision = await saveEvidence({ ...ctx, folderMap }, jpeg('other'));
  assert.match(collision.filingError, /different file/);
  assert.equal(collision.filed, false);
  assert.equal(actual.writes, 1);
  assert.equal(await actual.data.text(), 'first');
  assert.deepEqual(await filedPathsFor([await db.evidence.get(result.id)], id), {});
});

test('a file changed by another writer before commit is left intact', async () => {
  await linkFolder({});
  const dest = (await folderStatus()).destinationId;
  const dir = root.folders.get('04-money');
  const getHandle = dir.getFileHandle.bind(dir);
  dir.getFileHandle = async (...args) => {
    const handle = await getHandle(...args);
    const create = handle.createWritable.bind(handle);
    handle.createWritable = async (options) => {
      const writable = await create(options);
      const write = writable.write;
      writable.write = async (blob) => {
        await write(blob);
        handle.data = jpeg('external change');
        handle.touched++;
      };
      return writable;
    };
    return handle;
  };
  assert.match((await writeToFolder(dest, '04-money/photo.jpeg', jpeg('app'))).error, /different file/);
  const existing = dir.files.get('photo.jpeg');
  assert.equal(await existing.data.text(), 'external change');
  assert.equal(existing.writes, 0);
});

test('filing is per destination and renames do not refile; auto filing needs opt-in and permission', async () => {
  const evidence = await saveEvidence(ctx, jpeg('local'));
  await linkFolder({});
  const firstRoot = root;
  const firstId = (await folderStatus()).destinationId;
  assert.equal(await autoFilePendingUploads({}), null);
  await setAutoFiling(true);
  assert.equal((await autoFilePendingUploads({})).filed, 1);
  assert.equal((await autoFilePendingUploads({ '04-money': 'Receipts' })).filed, 0);
  assert.equal(firstRoot.folders.has('Receipts'), false);
  firstRoot.permission = 'denied';
  assert.equal(await autoFilePendingUploads({}), null);
  root = folder('My Sprint'); // Same display name, different handle.
  await linkFolder({ '04-money': 'Receipts' });
  assert.notEqual((await folderStatus()).destinationId, firstId);
  assert.equal((await folderStatus()).autoFile, false);
  // Only the legacy path shape counts as historical; a shared boolean alone
  // must not suppress work in a different destination.
  await db.evidence.put({ ...evidence, filed: true });
  assert.deepEqual((await filePendingUploads({ '04-money': 'Receipts' })).paths, [`Receipts/${evidence.filename}`]);
  firstRoot.permission = 'granted';
  root = firstRoot;
  await linkFolder({});
  assert.equal((await folderStatus()).destinationId, firstId);
  assert.equal((await filePendingUploads({ '04-money': 'Receipts' })).filed, 0);
});

test('legacy records preserve filenames and use canonical planned folders; stale blobs and offline cloud do not file', async () => {
  const saved = await saveEvidence(ctx, jpeg('old!'));
  const legacy = { ...saved, filed: true, mode: 'folder', filename: 'Power receipt.jpeg', targetPath: 'Old Root/old map/different.png' };
  await db.evidence.put(legacy);
  await linkFolder({ '04-money': 'Current Receipts' });
  const options = { '04-money': 'Current Receipts' };
  assert.equal((await filePendingUploads(options)).skippedHistorical, 1);
  assert.deepEqual((await filePendingUploads(options, { includeHistorical: true })).paths, ['Current Receipts/Power receipt.jpeg']);
  await db.evidence.put({ ...legacy, filed: false, updatedAt: legacy.updatedAt + 1, storagePath: 'u/updated.jpeg' });
  const run = await filePendingUploads(options);
  assert.equal(run.filed, 0);
  assert.equal(run.awaitingUpload, 1);
  assert.equal(cloudCalls, 0);
});

test('a cloud read completing after relink cannot write into a different folder', async () => {
  const saved = await saveEvidence(ctx, jpeg('mock'));
  await db.blobs.delete(saved.id);
  await db.evidence.put({ ...saved, storagePath: 'u/photo.jpeg' });
  await linkFolder({});
  const firstRoot = root;
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  mockCloud = { uid: 'u', scope: 'test', client: { storage: { from: () => ({ download: async () => {
    root = folder('Other folder');
    await linkFolder({});
    return { data: jpeg('mock') };
  } }) } } };
  const run = await filePendingUploads({});
  assert.equal(run.filed, 0);
  assert.match(run.errors[0].message, /linked folder changed/);
  assert.equal(firstRoot.folders.get('04-money').files.size, 0);
  assert.equal(root.folders.get('04-money').files.size, 0);
  assert.equal(cloudCalls, 1);
});
