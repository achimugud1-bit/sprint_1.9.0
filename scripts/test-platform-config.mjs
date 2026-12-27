import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (path) => readFileSync(join(root, path), 'utf8');

test('the installed web app keeps its PWA metadata and offline navigation policy', () => {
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

test('Capacitor and Android retain the existing app identity and build settings', () => {
  const capacitor = read('capacitor.config.ts');
  const android = read('android/app/build.gradle');
  const gradle = read('android/gradle/wrapper/gradle-wrapper.properties');
  const variables = read('android/variables.gradle');
  const packageJson = JSON.parse(read('package.json'));

  assert.match(capacitor, /appId:\s*'com\.davidachimugu\.sprintcommand'/);
  assert.match(capacitor, /appName:\s*'Sprint Command'/);
  assert.match(capacitor, /webDir:\s*'dist'/);
  assert.match(capacitor, /androidScheme:\s*'https'/);
  assert.match(android, /namespace\s+"com\.davidachimugu\.sprintcommand"/);
  assert.match(android, /applicationId\s+"com\.davidachimugu\.sprintcommand"/);
  assert.match(android, new RegExp(`versionName\\s+"${packageJson.version}"`));
  assert.match(android, /if\s*\(keystorePropertiesFile\.exists\(\)\)\s*\{\s*signingConfig\s+signingConfigs\.release/);
  assert.match(gradle, /gradle-8\.7-bin\.zip/);
  assert.match(variables, /compileSdkVersion\s*=\s*34/);
  assert.match(read('android/build.gradle'), /com\.android\.tools\.build:gradle:8\.2\.1/);
});

test('the existing Capacitor package scripts still provide sync and APK build commands', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.match(scripts['cap:sync'], /cap sync android/);
  assert.match(scripts['cap:apk'], /assembleRelease/);
});
