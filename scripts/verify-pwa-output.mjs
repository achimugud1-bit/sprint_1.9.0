import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const output = resolve(process.argv[2] ?? 'dist');
const manifestPath = join(output, 'manifest.webmanifest');
assert.ok(existsSync(manifestPath), 'Vite PWA build must emit manifest.webmanifest');

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
assert.equal(manifest.name, 'Sprint Command');
assert.equal(manifest.short_name, 'Sprint');
assert.equal(manifest.display, 'standalone');
assert.equal(manifest.start_url, '/');
assert.equal(manifest.theme_color, '#262624');

for (const [size, file] of [['192x192', 'icon-192.png'], ['512x512', 'icon-512.png']]) {
  assert.ok(manifest.icons.some((icon) => icon.sizes === size && icon.src === file), `PWA manifest must include ${file}`);
  assert.ok(existsSync(join(output, file)), `Built PWA must contain ${file}`);
}

const htmlPath = join(output, 'index.html');
assert.ok(existsSync(htmlPath), 'Vite build must emit index.html');
assert.match(readFileSync(htmlPath, 'utf8'), /manifest\.webmanifest/);

assert.ok(existsSync(join(output, 'sw.js')), 'Vite PWA build must emit the service worker');
assert.ok(readdirSync(output).some((file) => /^workbox-.*\.js$/.test(file)), 'Vite PWA build must emit its Workbox runtime');

process.stdout.write('PWA output smoke test passed.\n');
