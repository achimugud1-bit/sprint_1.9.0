import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (path) => readFileSync(join(root, path), 'utf8');

test('the website keeps its PWA metadata and offline navigation policy', () => {
  const vite = read('vite.config.ts');
  assert.match(vite, /VitePWA\s*\(/);
  assert.match(vite, /registerType:\s*'autoUpdate'/);
  assert.match(vite, /navigateFallback:\s*'index\.html'/);
  assert.match(vite, /navigateFallbackDenylist:\s*\[/);
  assert.match(vite, /globIgnores:\s*\['\*\*\/pdf-\*\.js'\]/);
  assert.match(vite, /name:\s*'Sprint Command'/);
  assert.match(vite, /short_name:\s*'Sprint'/);
  assert.match(vite, /display:\s*'standalone'/);
  assert.match(vite, /start_url:\s*'\/'/);
  assert.ok(existsSync(join(root, 'public/icon-192.png')));
  assert.ok(existsSync(join(root, 'public/icon-512.png')));
});
