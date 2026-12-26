import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { requireMatchingOwner, scopeFor, validateCloudConfig } from '../src/lib/cloudAuthConfig.ts';

const project = 'https://sprint.example';
const publicKey = 'sb_publishable_fake_test_key';
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const fixtureJwt = (role) => `${encode({ alg: 'HS256' })}.${encode({ role })}.fake-signature`;

const rejectSafe = (fn, input) => assert.throws(fn, (error) => {
  assert.equal(error.code, 'configuration');
  assert.ok(!error.message.includes(input));
  return true;
});

test('cloud configuration canonicalizes project origins and accepts only public key types', () => {
  assert.deepEqual(validateCloudConfig(' HTTPS://SPRINT.EXAMPLE:443/ ', ` ${publicKey} `), { url: project, key: publicKey });
  assert.equal(validateCloudConfig(project, fixtureJwt('anon')).key, fixtureJwt('anon'));
  for (const key of ['sb_secret_fake_test_key', fixtureJwt('service_role'), fixtureJwt('authenticated'), 'malformed.key.fixture']) {
    rejectSafe(() => validateCloudConfig(project, key), key);
  }
});

test('cloud configuration rejects non-HTTPS, credentials, paths, queries and fragments without echoing input', () => {
  for (const url of ['http://sprint.example', 'https://user:pass@sprint.example', `${project}/rest/v1`, `${project}?`, `${project}#`, 'https://sprint.example\\foo']) {
    rejectSafe(() => validateCloudConfig(url, publicKey), url);
  }
});

test('cloud owner checks both project and user and honors a legacy owner before migration', () => {
  const owner = scopeFor(project, 'owner-uid');
  assert.doesNotThrow(() => requireMatchingOwner(owner, 'owner-uid', undefined, null));
  assert.doesNotThrow(() => requireMatchingOwner(owner, 'owner-uid', undefined, 'owner-uid'));
  assert.doesNotThrow(() => requireMatchingOwner(owner, 'owner-uid', owner, 'owner-uid'));
  assert.throws(() => requireMatchingOwner(owner, 'owner-uid', undefined, 'other-uid'), { code: 'mismatch' });
  assert.throws(() => requireMatchingOwner(owner, 'owner-uid', scopeFor('https://other.example', 'owner-uid'), null), { code: 'mismatch' });
  assert.throws(() => requireMatchingOwner(owner, 'owner-uid', scopeFor(project, 'other-uid'), null), { code: 'mismatch' });
});

test('runtime authorizes only verified local owners and aborts obsolete requests', async (t) => {
  const runtimeUrl = new URL('../src/lib/supabase.ts', import.meta.url).href;
  const local = new Map([['sc.supabase.uid', 'owner-uid']]);
  const rows = new Map();
  let activeAuth;
  let transport;
  const restore = (name, value) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    });
  };
  restore('localStorage', {
    getItem: (key) => local.get(key) ?? null,
    setItem: (key, value) => local.set(key, value),
    removeItem: (key) => local.delete(key),
  });
  restore('window', { location: { origin: project } }); // The configured project can share the app origin.
  restore('fetch', (input, init) => new Promise((_resolve, reject) => {
    assert.ok(init.signal);
    assert.equal(init.redirect, 'error');
    const request = new Request(input, init);
    assert.equal(new URL(request.url).origin, window.location.origin);
    assert.equal(request.cache, 'no-store');
    assert.equal(request.headers.get('Authorization'), 'Bearer mock-token');
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  }));
  restore('__mockCloudDb', {
    kv: { get: async (key) => rows.get(key), add: async (row) => rows.set(row.key, row) },
    transaction: async (_mode, _table, action) => action(),
  });
  restore('__mockCloudClient', (_url, _key, options) => {
    const auth = { session: null, error: null, insideCallback: false };
    auth.onAuthStateChange = (callback) => {
      auth.emit = (session) => {
        auth.session = session;
        auth.insideCallback = true;
        callback('SIGNED_IN', session);
        auth.insideCallback = false;
      };
      queueMicrotask(() => auth.emit(auth.session));
      return { data: { subscription: { unsubscribe() {} } } };
    };
    auth.getSession = async () => ({ data: { session: auth.session }, error: auth.error });
    auth.getUser = async () => ({ data: { user: auth.session?.user }, error: null });
    auth.stopAutoRefresh = async () => {};
    activeAuth = auth;
    transport = options.global.fetch;
    return { auth, removeAllChannels: async () => {} };
  });
  const virtual = (source) => ({ url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true });
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === runtimeUrl) {
      if (specifier === '@supabase/supabase-js') return virtual('export const createClient = globalThis.__mockCloudClient;');
      if (specifier === './db') return virtual('export const db = globalThis.__mockCloudDb;');
      if (specifier === './cloudAuthConfig') return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  } });
  const auth = await import(runtimeUrl).finally(() => hooks.deregister());
  const session = (id) => ({ user: { id, email: 'fixture@example.com' } });
  assert.equal(await auth.getCloudSyncContext(), null);
  auth.saveSupabase(project, publicKey);
  assert.equal(await auth.getCloudSyncContext(), null);
  assert.equal(rows.size, 0);
  activeAuth.error = { message: 'private upstream error' };
  await assert.rejects(auth.getCloudSyncContext(), (error) => error.code === 'session' && !error.message.includes('upstream'));
  activeAuth.error = null;

  let callbackRan = false;
  const stop = auth.onAuthChange(() => { assert.equal(activeAuth.insideCallback, false); callbackRan = true; });
  activeAuth.emit(session('other-uid'));
  assert.equal(callbackRan, false);
  await assert.rejects(auth.getCloudSyncContext(), { code: 'mismatch' });
  await assert.rejects(transport(`${project}/rest/v1/evidence`));
  assert.equal(rows.size, 0);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(callbackRan, true);
  stop();

  activeAuth.emit(session('owner-uid'));
  const initialContext = await auth.getCloudSyncContext();
  assert.equal(initialContext.scope, scopeFor(project, 'owner-uid'));
  assert.equal(rows.size, 1);
  activeAuth.emit(session('other-uid'));
  activeAuth.emit(session('owner-uid'));
  assert.throws(() => auth.assertCloudSyncContextCurrent(initialContext), { code: 'stale' });
  await assert.rejects(transport(`${project}/rest/v1/evidence`));
  const context = await auth.getCloudSyncContext();
  const request = new Request(`${project}/rest/v1/evidence`, {
    cache: 'force-cache', headers: { Authorization: 'Bearer mock-token' },
  });
  const aborts = assert.rejects(transport(request), { name: 'AbortError' });
  auth.saveSupabase('https://other.example', publicKey);
  await aborts;
  assert.throws(() => auth.assertCloudSyncContextCurrent(context), { code: 'stale' });
  assert.equal(await auth.getCloudSyncContext(), null);
  activeAuth.emit(session('owner-uid'));
  await assert.rejects(auth.getCloudSyncContext(), { code: 'mismatch' });
  auth.clearSupabase();
  assert.equal(rows.size, 1);
  assert.equal(await auth.getCloudSyncContext(), null);
});
