// Node 24. Mock the browser, database boundary and Storage; no account or network.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { beforeEach, test } from 'node:test';
import { resolveObjectURL } from 'node:buffer';

const src = new URL('../src/', import.meta.url).href;
const stubs = {
  '../../../../store/useStore': 'export const useStore = { getState: () => globalThis.folderTest.store };',
  '../../../../lib/db': 'export const { db, enqueue } = globalThis.folderTest; export const newId = () => crypto.randomUUID();',
  '../../../../lib/fileQueue': 'export function saveEvidence() { throw new Error("Unexpected saveEvidence mock path"); }',
  '../../../browser/client/browserService': 'export const runActiveBrowserAction = async () => ({});',
  './db': 'export const { db, enqueue } = globalThis.folderTest; export const newId = () => crypto.randomUUID();',
  '../store/useStore': 'export const useStore = { getState: () => globalThis.folderTest.store };',
  './aiPrefs': 'export const loadAiPrefs = () => ({ controlEnabled: true });',
  './supabase': 'export const { getCloudSyncContext, assertCloudSyncContextCurrent, getBrowserServiceCredential } = globalThis.folderTest;',
  '@capacitor/core': 'export const Capacitor = { isNativePlatform: () => globalThis.folderTest.native };',
  '@capacitor/filesystem': 'export const Directory = { Cache: "Cache" }; export const Encoding = { UTF8: "utf8" }; export const { Filesystem } = globalThis.folderTest;',
  '@capacitor/share': 'export const { Share } = globalThis.folderTest;',
};
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(src)) {
      if (Object.hasOwn(stubs, specifier)) return { url: `mock:${specifier}`, shortCircuit: true };
      const pathOnly = specifier.split(/[?#]/, 1)[0];
      if (specifier.startsWith('.') && !/\.[a-z0-9]+$/i.test(pathOnly)) return next(`${specifier}.ts`, context);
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
    filter: (predicate) => ({ first: async () => [...data.values()].find(predicate) }),
    snapshot: () => new Map(data), restore: (old) => { data = old; },
  };
}
const db = { kv: table('key'), evidence: table('id'), blobs: table('id'), outbox: table('seq') };
const tables = Object.values(db);
let transactionLock = Promise.resolve();
db.transaction = (_mode, ...args) => {
  const run = transactionLock.then(async () => {
    const fn = args.pop();
    const snapshots = args.map((t) => t.snapshot());
    try { return await fn(); }
    catch (err) { args.forEach((t, i) => t.restore(snapshots[i])); throw err; }
  });
  transactionLock = run.catch(() => undefined);
  return run;
};
let seq, failEnqueue, cloudCalls, mockCloud, nativeWrites, nativeShares, afterNativeWrite;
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
  getBrowserServiceCredential: async () => { throw new Error('Unexpected browser session'); },
  assertCloudSyncContextCurrent: (ctx) => { if (ctx !== mockCloud) throw new Error('Cloud account changed'); },
  Filesystem: {
    writeFile: async (options) => { nativeWrites.push(options); await afterNativeWrite?.(); },
    getUri: async ({ path }) => ({ uri: `file:///${path}` }),
  },
  Share: { share: async (options) => nativeShares.push(options) },
};

const { DAYS } = await import('../src/data/days.ts');
const { FOLDER_KEYS } = await import('../src/data/planConstants.ts');
const { resolveFolderMap, parseTargetPath, evidenceFilename } = await import('../src/lib/folderPaths.ts');
const { folderStatus, linkFolder, writeToFolder, unlinkFolder, requestFolderPermission, setAutoFiling } = await import('../src/lib/folder.ts');
const { saveEvidence, filePendingUploads, filedPathsFor, autoFilePendingUploads, downloadEvidence } = await import('../src/lib/fileQueue.ts');
const { executeTool } = await import('../src/lib/aiTools.ts');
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
  nativeWrites = [];
  nativeShares = [];
  afterNativeWrite = undefined;
  globalThis.folderTest.native = false;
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
  await assert.rejects(saveEvidence(ctx, jpeg('unauthorized')), /occupied/);
  failEnqueue = true;
  await assert.rejects(saveEvidence(ctx, jpeg('replacement'), undefined, { replace: evidence }), /outbox failure/);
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
  const collision = await saveEvidence({ ...ctx, folderMap }, jpeg('other'), undefined, { replace: current });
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

test('simultaneous attachments cannot overwrite a newly occupied slot; approval is revision-bound', async () => {
  const [first, second] = await Promise.allSettled([saveEvidence(ctx, jpeg('first')), saveEvidence(ctx, jpeg('second'))]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(second.status, 'rejected');
  assert.match(second.reason.message, /occupied/);
  const previous = first.value;
  const replaced = await saveEvidence(ctx, jpeg('third'), undefined, { replace: previous });
  assert.ok(replaced.updatedAt > previous.updatedAt);
  await assert.rejects(saveEvidence(ctx, jpeg('fourth'), undefined, { replace: previous }), /slot changed/);
  assert.equal(await (await db.blobs.get(previous.id)).data.text(), 'third');
  assert.equal((await db.outbox.toArray()).length, 2);
});

test('verification detects moved or altered copies without writing; File pending can restore a missing copy', async () => {
  await linkFolder({});
  const attached = await saveEvidence(ctx, jpeg('first'));
  const row = await db.evidence.get(attached.id);
  const { destinationId } = await folderStatus();
  const dir = root.folders.get('04-money');
  const disk = dir.files.get(attached.filename);
  disk.data = jpeg('other'); // Same byte count and modification metadata as the original.
  assert.deepEqual(await filedPathsFor([row], destinationId), {});
  assert.equal(disk.writes, 1);
  let run = await filePendingUploads({});
  assert.match(run.errors[0].message, /different file/);
  assert.equal(await disk.data.text(), 'other');
  dir.files.delete(attached.filename);
  assert.deepEqual(await filedPathsFor([row], destinationId), {});
  assert.equal(dir.files.size, 0);
  run = await filePendingUploads({});
  assert.equal(run.filed, 1);
  assert.equal(await dir.files.get(attached.filename).data.text(), 'first');
  assert.deepEqual(await filedPathsFor([row], destinationId), { [row.id]: attached.targetPath });
  await db.blobs.delete(row.id);
  assert.deepEqual(await filedPathsFor([row], destinationId), { [row.id]: attached.targetPath });
  root.permission = 'prompt';
  assert.deepEqual(await filedPathsFor([row], destinationId), {});
  assert.equal(root.permission, 'prompt');
});

test('native downloads stage attachment bytes and recheck the evidence revision before sharing', async () => {
  globalThis.folderTest.native = true;
  const row = await saveEvidence(ctx, jpeg('local attachment'));
  assert.equal(await downloadEvidence(row), 'shared');
  assert.equal(nativeWrites[0].directory, 'Cache');
  assert.equal(atob(nativeWrites[0].data), 'local attachment');
  assert.equal(nativeShares[0].files.length, 1);
  assert.ok(nativeShares[0].files[0].endsWith(`/${row.filename}`));
  assert.deepEqual(await db.kv.toArray(), []);
  afterNativeWrite = async () => db.evidence.put({ ...row, updatedAt: row.updatedAt + 1 });
  await assert.rejects(downloadEvidence(row), /evidence changed/);
  assert.equal(nativeShares.length, 1);
  assert.notEqual(nativeWrites[1].path, nativeWrites[0].path);
});

test('browser downloads use a blob link and never stage files for native sharing', async () => {
  const row = await saveEvidence(ctx, jpeg('browser attachment'));
  const clicked = [];
  const prevTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => { fn(); };
  globalThis.document = {
    createElement: () => ({ click() { clicked.push({ name: this.download, blob: resolveObjectURL(this.href) }); }, remove() {} }),
    body: { appendChild() {} },
  };
  try { assert.equal(await downloadEvidence(row), 'downloaded'); }
  finally { globalThis.setTimeout = prevTimeout; delete globalThis.document; }
  assert.equal(clicked[0].name, row.filename);
  assert.equal(await clicked[0].blob.text(), 'browser attachment');
  assert.deepEqual(nativeWrites, []);
  assert.deepEqual(await db.kv.toArray(), []);
});

test('Thiã cannot replace an explicit slot even when its snapshot says the slot is empty', async () => {
  const original = await saveEvidence(ctx, jpeg('keep it'));
  globalThis.folderTest.store = {
    evidence: [], // A stale chat store must not bypass the database check.
    settings: { scenario: 'B', folderMap: {}, rootName: 'sprint' },
    hydrate: () => assert.fail('A rejected write should not hydrate'),
  };
  const toolCtx = { images: ['data:image/jpeg;base64,Y2hhbmdl'] };
  const response = await executeTool('file_evidence', { slotId: slot.id, replace: true }, toolCtx);
  assert.equal(response.ok, false);
  assert.match(response.detail, /occupied/);
  assert.equal(await (await db.blobs.get(original.id)).data.text(), 'keep it');
  assert.equal((await db.outbox.toArray()).length, 1);
});
