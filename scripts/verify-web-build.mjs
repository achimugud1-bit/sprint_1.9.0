// Check the Vite production output before publishing it or copying it to Android.
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? 'dist');
const assets = join(root, 'assets');
const index = await readFile(join(root, 'index.html'), 'utf8');
const entry = index.match(/<script\b[^>]*\bsrc="(\/assets\/index-[\w-]+\.js)"/);
assert.ok(entry, 'The web app is missing its bundled JavaScript entry');
const main = await readFile(join(root, entry[1].slice(1)), 'utf8');
const app = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
assert.ok(main.includes(app.version), `The bundle does not report the source version ${app.version}`);

const names = await readdir(assets);
const workers = names.filter((name) => /^pdf\.worker(?:\.min)?-[\w-]+\.(?:mjs|js)$/.test(name));
assert.equal(workers.length, 1, 'Expected exactly one version-matched PDF.js worker in the web bundle');
assert.ok((await stat(join(assets, workers[0]))).size > 0, 'The bundled PDF.js worker is empty');
assert.ok(main.includes(basename(workers[0])), 'The app does not reference the bundled PDF.js worker');

const sw = await readFile(join(root, 'sw.js'), 'utf8');
assert.ok(!sw.includes('supabase-rest'), 'The service worker must not cache authenticated sync responses');
const manifest = JSON.parse(await readFile(join(root, 'manifest.webmanifest'), 'utf8'));
assert.equal(manifest.name, 'Sprint Command');
console.log(`Verified web bundle ${app.version}: entry, PDF worker, service worker, and app manifest.`);
