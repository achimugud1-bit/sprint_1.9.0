import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { registerHooks } from 'node:module';

const source = new URL('../src/', import.meta.url).href;
const mocks = {
  'dexie': `
    export default class FakeDexie {
      constructor() { this.files = globalThis.workspaceTest.filesTable; }
      version(number) {
        const entry = { number };
        globalThis.workspaceTest.versions.push(entry);
        return {
          stores(schema) {
            entry.schema = schema;
            return {
              upgrade(migration) { entry.upgrade = migration; return this; },
            };
          },
        };
      }
    }
  `,
  '../../../../lib/supabase': 'export async function getCloudSyncContext() { return globalThis.workspaceTest.getContext(); }',
  '../../../../lib/db': 'export const db = globalThis.workspaceTest.accountDb;',
};

const rows = new Map();
const filesTable = {
  put: async (row) => rows.set(row.id, row),
  get: async (id) => rows.get(id),
  delete: async (id) => rows.delete(id),
  where: (field) => ({
    equals: (value) => ({
      toArray: async () => [...rows.values()].filter((row) => row[field] === value),
    }),
  }),
  toCollection: () => ({
    modify: async (change) => {
      for (const row of rows.values()) await change(row);
    },
  }),
};

let context;
let contextError;
let ownerScope;
const versions = [];
const accountDb = {
  kv: {
    get: async (key) => key === 'cloudSyncOwner' && ownerScope ? { value: ownerScope } : undefined,
  },
};
globalThis.workspaceTest = {
  filesTable,
  accountDb,
  versions,
  getContext: async () => {
    if (contextError) throw contextError;
    return context;
  },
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

const {
  WORKSPACE_FILE_LIMIT,
  workspaceFileError,
  getWorkspaceScope,
  saveWorkspaceFile,
  listWorkspaceFiles,
  getWorkspaceFile,
  deleteWorkspaceFile,
} = await import('../src/features/browser/workspace/api/workspaceFiles.ts');
hook.deregister();

const scopeA = JSON.stringify(['https://project.example', 'user-a']);
const scopeB = JSON.stringify(['https://other-project.example', 'user-b']);
const sampleFile = () => new File(['private workspace content'], 'notes.txt', { type: 'text/plain' });

beforeEach(() => {
  rows.clear();
  context = { scope: scopeA };
  contextError = null;
  ownerScope = scopeA;
});

test('workspace files are tagged with the verified project and user scope', async () => {
  const saved = await saveWorkspaceFile(sampleFile());
  assert.equal(saved.ownerScope, scopeA);
  const listed = await listWorkspaceFiles();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, saved.id);
  assert.equal(Object.hasOwn(listed[0], 'ownerScope'), false);
});

test('workspace writes reject if the active project or account changed after scope capture', async () => {
  const expectedScope = await getWorkspaceScope();
  context = { scope: scopeB };

  await assert.rejects(
    saveWorkspaceFile(sampleFile(), expectedScope),
    /project or account changed/i,
  );
  assert.equal(rows.size, 0, 'a file from the previous operation must not be written into the new owner scope');
});

test('a different project or account cannot list, read, or delete another scope\'s files', async () => {
  const saved = await saveWorkspaceFile(sampleFile());
  context = { scope: scopeB };

  assert.deepEqual(await listWorkspaceFiles(), []);
  assert.equal(await getWorkspaceFile(saved.id), undefined);
  await deleteWorkspaceFile(saved.id);
  assert.equal(rows.has(saved.id), true, 'a foreign-scope delete must be a no-op');
});

test('ownership-validation failures fail closed instead of falling back to the old scope', async () => {
  const saved = await saveWorkspaceFile(sampleFile());
  contextError = new Error('This device belongs to a different cloud account.');

  await assert.rejects(listWorkspaceFiles(), /different cloud account/);
  await assert.rejects(getWorkspaceFile(saved.id), /different cloud account/);
  await assert.rejects(deleteWorkspaceFile(saved.id), /different cloud account/);
  assert.equal(rows.has(saved.id), true);
});

test('signed-out local access retains the last verified owner scope', async () => {
  const saved = await saveWorkspaceFile(sampleFile());
  context = null;

  const listed = await listWorkspaceFiles();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, saved.id);
});

test('the version-2 upgrade assigns legacy files to the recorded owner without deleting bytes', async () => {
  const legacy = {
    id: 'legacy-file', name: 'legacy.txt', type: 'text/plain', size: 6,
    updatedAt: 10, data: new Blob(['legacy']),
  };
  rows.set(legacy.id, legacy);
  const migration = versions.find((version) => version.number === 2)?.upgrade;
  assert.equal(typeof migration, 'function');

  await migration({ table: (name) => {
    assert.equal(name, 'files');
    return filesTable;
  } });

  assert.equal(legacy.ownerScope, scopeA);
  assert.equal(await legacy.data.text(), 'legacy');
  context = { scope: scopeB };
  assert.deepEqual(await listWorkspaceFiles(), []);
});

test('legacy files on a device with no cloud owner remain device-only', async () => {
  ownerScope = null;
  context = null;
  const legacy = {
    id: 'device-file', name: 'device.txt', type: 'text/plain', size: 6,
    updatedAt: 10, data: new Blob(['device']),
  };
  rows.set(legacy.id, legacy);
  const migration = versions.find((version) => version.number === 2)?.upgrade;

  await migration({ table: () => filesTable });

  assert.equal(legacy.ownerScope, 'device:unclaimed');
  assert.equal((await listWorkspaceFiles()).length, 1);
});

test('workspace files retain supported-format and 25 MB validation', () => {
  assert.equal(WORKSPACE_FILE_LIMIT, 25 * 1024 * 1024);
  assert.equal(workspaceFileError({ name: 'notes.txt', type: 'text/plain', size: 1 }), null);
  assert.match(workspaceFileError({ name: 'archive.exe', type: 'application/octet-stream', size: 1 }) ?? '', /Choose an image/);
  assert.match(workspaceFileError({ name: 'large.pdf', type: 'application/pdf', size: WORKSPACE_FILE_LIMIT + 1 }) ?? '', /25 MB/);
});
