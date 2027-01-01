// Run with: node --test scripts/test-sprint-guide-overrides.mjs
// Locks the guide overrides: Fiverr/Upwork retired from active slots, Day 71 = 95 min,
// Day 2 verification is a historical milestone, the day override, and folder names.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { build } = await import(process.env.ESBUILD_MODULE || 'esbuild');
const root = fileURLToPath(new URL('../', import.meta.url));
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: {
    contents: `export * from './src/data/days'; export * from './src/data/planConstants';
      export { tasksForScenario, hoursForScenario } from './src/lib/compute';`,
    resolveDir: root, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
});
const dir = mkdtempSync(join(tmpdir(), 'sc-overrides-'));
const file = join(dir, 'mod.mjs');
writeFileSync(file, outputFiles[0].text);
const m = await import(pathToFileURL(file).href);

const tasks = (n) => m.DAYS[n - 1].tasks;
const ALL_TASK_TEXT = (n) => tasks(n).map((t) => `${t.title} ${t.detail}`).join(' ');

test('Day 71 is 95 minutes: 10 admin + 20 outreach + 60 delivery + 5 phone log', () => {
  const mins = tasks(71).map((t) => t.minutes);
  assert.equal(mins.reduce((a, b) => a + b, 0), 95);
  assert.deepEqual(mins, [10, 20, 60, 5]);
  const text = ALL_TASK_TEXT(71) + ' ' + m.DAYS[70].banner.join(' ');
  assert.match(text, /lifts on 1 Mar/);
  assert.doesNotMatch(text, /keep (study )?paused until Week 12 ends/i);
});

test('no active Fiverr task remains on Days 3 and 57–84 (banners may explain the restriction)', () => {
  assert.doesNotMatch(tasks(3).map((t) => `${t.title} ${t.detail}`).join(' '), /Fiverr/);
  for (let n = 57; n <= 84; n++) {
    assert.doesNotMatch(tasks(n).map((t) => `${t.title} ${t.detail}`).join(' '), /Fiverr/, `Day ${n}`);
  }
});

test('no Upwork proposal slot remains active (Days 8–84)', () => {
  for (let n = 8; n <= 84; n++) assert.doesNotMatch(ALL_TASK_TEXT(n), /Upwork proposal/i, `Day ${n}`);
  assert.match(ALL_TASK_TEXT(8), /Direct Outreach \(Email\/LinkedIn\/IG\) or Platform Alternative/);
});

test('Day 2 Fiverr ID verification is a historical, already-done milestone', () => {
  const t = tasks(2).find((x) => x.id === 'd02-t1');
  assert.equal(t.seedDone, true);
  assert.match(t.title, /historical, done/);
});

test('Season 2 scenario hours and default match the overrides (A 2.5h, B 1.5h, C 4h)', () => {
  assert.deepEqual(m.SCENARIO_HOURS, { A: '2.5h', B: '1.5h', C: '4h' });
  assert.equal(m.hoursForScenario(m.DAYS[42], 'C'), '4h');
  assert.equal(m.hoursForScenario(m.DAYS[42], 'A'), '2.5h');
  assert.equal(m.hoursForScenario(m.DAYS[42], 'B'), m.DAYS[42].hours);
});

test('folder names are the guide names and are the defaults', () => {
  assert.deepEqual(m.FOLDER_KEYS, ['01-admin', '02-proof', '03-outreach', '04-money', '05-learn', '06-checkpoints']);
  for (const k of m.FOLDER_KEYS) assert.equal(m.FOLDERS[k], k);
  assert.equal(m.ROOT_NAME, 'sprint');
});

test('the day override wins when valid; otherwise the real calendar date decides', () => {
  const real = new Date(2027, 0, 1); // Day 12
  assert.equal(m.currentDayNumber(real), 12);
  assert.equal(m.activeDayNumber(11, real), 11);
  assert.equal(m.activeDayNumber(null, real), 12);
  for (const bad of [0, 85, 3.5, Number.NaN, '7']) assert.equal(m.activeDayNumber(bad, real), 12, String(bad));
  assert.equal(m.activeDayNumber(84, real), 84);
  assert.equal(m.DAYS[11].date, '2027-01-01'); // plan dates are never moved by the override
});

test('Shopify referral link uses the agreed placeholder until the real ID is set', () => {
  assert.equal(m.SHOPIFY_REFERRAL_LINK, 'https://shopify.pxf.io/[YOUR-REFERRAL-ID]');
});
