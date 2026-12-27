
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const sourceRoot = new URL('../src/', import.meta.url).href;
const tableNames = ["taskCompletion","touches","money","rituals","evidence","guides","outbox","kv","blobs"];
const mocks = {
  dexie: `
    export default class FakeDexie {
      constructor(name) {
        this.name = name;
        for (const table of ["taskCompletion","touches","money","rituals","evidence","guides","outbox","kv","blobs"]) this[table] = { name: table };
      }
      version() {
        return { stores: () => ({ upgrade: () => undefined }) };
      }
    }
  `,
};
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(sourceRoot)) {
      if (Object.hasOwn(mocks, specifier)) return { url: `mock:${specifier}`, shortCircuit: true };
      const pathOnly = specifier.split(/[?#]/, 1)[0];
      if (specifier.startsWith('.') && !/\\.[a-z0-9]+$/i.test(pathOnly)) return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith('mock:')) return { format: 'module', source: mocks[url.slice(5)], shortCircuit: true };
    return next(url, context);
  },
});

const { db } = await import('../src/lib/db.ts');
hook.deregister();

test('Dexie table properties survive subclass initialization with define semantics enabled', () => {
  assert.equal(db.name, 'sprint-command');
  for (const table of tableNames) {
    assert.deepEqual(db[table], { name: table }, `Dexie did not retain the ${table} table property`);
  }
});
