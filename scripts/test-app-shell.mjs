import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { captureInstallPrompt, getInstallState, requestInstall, subscribeInstall } from '../src/lib/pwaInstall.ts';

function announce(browser, prompt, userChoice = Promise.resolve({ outcome: 'dismissed' })) {
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice });
  browser.dispatchEvent(event);
  return event;
}

test('installation is retained before Settings mounts and each prompt is consumed once', async (t) => {
  const browser = new EventTarget();
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: browser, configurable: true });
  t.after(() => oldWindow ? Object.defineProperty(globalThis, 'window', oldWindow) : delete globalThis.window);
  captureInstallPrompt();
  captureInstallPrompt(); // Startup is idempotent.

  let uses = 0;
  const first = announce(browser, async () => { uses++; });
  assert.equal(first.defaultPrevented, true);
  assert.equal(getInstallState(), 'ready');

  const states = [];
  const off = subscribeInstall(() => states.push(getInstallState()));
  await Promise.all([requestInstall(), requestInstall()]);
  assert.equal(uses, 1);
  assert.deepEqual(states, ['prompting', 'dismissed']);

  announce(browser, async () => { throw new Error('Browser prompt rejected'); });
  await requestInstall();
  assert.equal(getInstallState(), 'failed');
  await requestInstall();
  assert.equal(getInstallState(), 'failed');

  announce(browser, async () => ({ outcome: 'accepted' }));
  await requestInstall();
  assert.equal(getInstallState(), 'accepted');

  let finish;
  announce(browser, () => new Promise((resolve) => { finish = resolve; }));
  const pending = requestInstall();
  assert.equal(getInstallState(), 'prompting');
  browser.dispatchEvent(new Event('appinstalled'));
  finish({ outcome: 'accepted' });
  await pending;
  assert.equal(getInstallState(), 'installed');
  announce(browser, async () => { uses++; });
  await requestInstall();
  assert.equal(uses, 1);
  off();
});

test('service worker activation removes only the old Supabase runtime cache', async () => {
  const source = await readFile(new URL('../public/remove-legacy-rest-cache.js', import.meta.url), 'utf8');
  const stores = new Set(['supabase-rest', 'workbox-precache-v2', 'unrelated']);
  let activate;
  runInNewContext(source, { self: {
    addEventListener: (event, callback) => { assert.equal(event, 'activate'); activate = callback; },
    caches: { delete: async (name) => stores.delete(name) },
  } });
  let finished;
  activate({ waitUntil: (promise) => { finished = promise; } });
  assert.ok(finished);
  await finished;
  assert.deepEqual([...stores], ['workbox-precache-v2', 'unrelated']);
});

test('PDF attachment binds same-package worker URL before parsing; disposes failed loads', async (t) => {
  const source = new URL('../src/lib/docText.ts', import.meta.url).href;
  const worker = '/assets/pdf.worker.min-fixture.mjs';
  const workerOptions = {};
  const pdf = new File(['%PDF-1.4\nordinary text PDF fixture'], 'notes.pdf', { type: 'application/pdf' });
  let destroyed = 0;
  let fail = false;
  const oldPdf = Object.getOwnPropertyDescriptor(globalThis, '__mockPdf');
  Object.defineProperty(globalThis, '__mockPdf', { configurable: true, value: {
    GlobalWorkerOptions: workerOptions,
    getDocument(options) {
      assert.equal(workerOptions.workerSrc, worker);
      assert.ok(Buffer.from(options.data).toString().startsWith('%PDF-1.4'));
      assert.equal(options.isEvalSupported, false);
      return {
        promise: fail ? Promise.reject(new Error('Bad PDF')) : Promise.resolve({
          numPages: 2,
          getPage: (page) => ({ getTextContent: () => ({ items: [{ str: `Page ${page}` }, { str: 'text' }] }) }),
        }),
        destroy: async () => { destroyed++; },
      };
    },
  } });
  t.after(() => oldPdf ? Object.defineProperty(globalThis, '__mockPdf', oldPdf) : delete globalThis.__mockPdf);
  const virtual = (js) => ({ url: `data:text/javascript,${encodeURIComponent(js)}`, shortCircuit: true });
  const workerImports = [];
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === source) {
      if (specifier === 'pdfjs-dist/legacy/build/pdf.mjs') {
        return virtual('export const { GlobalWorkerOptions, getDocument } = globalThis.__mockPdf;');
      }
      if (specifier === 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url') {
        workerImports.push(specifier);
        return virtual(`export default ${JSON.stringify(worker)};`);
      }
    }
    return next(specifier, context);
  } });
  t.after(() => hooks.deregister());
  const { extractDocText } = await import(source);
  assert.equal(workerImports.length, 1);
  assert.equal(await extractDocText(pdf), 'Page 1 text\nPage 2 text');
  fail = true;
  await assert.rejects(extractDocText(pdf), /Bad PDF/);
  assert.equal(destroyed, 2);
  assert.equal(await extractDocText(new File(['  test\r\ntext\n'], 'note.txt')), 'test\ntext');
});

test('APK script reports the Gradle artifact and rejects missing output', async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), 'sc-apk-script-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const out = join(fixture, 'android/app/build/outputs/apk/release');
  const bin = join(fixture, 'bin');
  const scriptDir = join(fixture, 'scripts');
  await Promise.all([out, bin, scriptDir].map((dir) => mkdir(dir, { recursive: true })));
  const script = join(scriptDir, 'build-apk.sh');
  const stub = '#!/bin/sh\nexit 0\n';
  await Promise.all([
    copyFile(new URL('./build-apk.sh', import.meta.url), script),
    ...[join(bin, 'npm'), join(bin, 'npx'), join(fixture, 'android/gradlew')].map((path) =>
      writeFile(path, stub, { mode: 0o755 })),
  ]);
  const signed = 'app-release.apk';
  const unsigned = 'app-release-unsigned.apk';
  await Promise.all([signed, unsigned].map((name) => writeFile(join(out, name), 'fixture')));
  const metadata = join(out, 'output-metadata.json');
  const setOutput = (outputFile) => writeFile(metadata, JSON.stringify({ elements: [{ outputFile }] }));
  const build = () => spawnSync('bash', [script], {
    encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  await setOutput(unsigned);
  const withoutKey = build();
  assert.equal(withoutKey.status, 0, withoutKey.stderr);
  assert.equal(withoutKey.stdout.trim(), `Unsigned APK (not installable until signed): ${join(out, unsigned)}`);
  await setOutput(signed);
  const withKey = build();
  assert.equal(withKey.status, 0, withKey.stderr);
  assert.equal(withKey.stdout.trim(), `Signed APK (installable): ${join(out, signed)}`);
  await rm(join(out, signed));
  const missing = build();
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Release APK missing or empty/);
  assert.equal(missing.stdout, '');
});
