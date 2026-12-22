// Backup format + local-date tests (Node). Same esbuild loader pattern as test-logic.mjs.
process.env.TZ = 'Africa/Lagos'; // the app is used in Nigeria (UTC+1)

import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function load(entry) {
  const res = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error', loader: { '.md': 'text' } });
  const dir = mkdtempSync(join(tmpdir(), 'sc-b-'));
  const file = join(dir, 'm.mjs');
  writeFileSync(file, res.outputFiles[0].text);
  return import(pathToFileURL(file).href);
}

const fmt = await load('src/lib/backupFormat.ts');
const compute = await load('src/lib/compute.ts');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
};

const touch = { id: 't1', date: '2026-12-23', updatedAt: 100 };
const money = { id: 'm1', job: 'x', updatedAt: 200 };
const tc = { taskId: 'd01-t1', done: true, doneAt: 1, updatedAt: 300 };
const rit = { week: 1, updatedAt: 400 };
const ev = { id: 'd01-t4-e1', updatedAt: 500 };
const gd = { dayN: 1, title: 'DAY 1', raw: 'x', sections: [], updatedAt: 600 };
const tables = { taskCompletion: [tc], touches: [touch], money: [money], rituals: [rit], evidence: [ev], guides: [gd] };

// 1. round trip
const text = JSON.stringify(fmt.buildBackup(tables, { clearance: true }, new Date('2027-01-05T10:00:00Z')));
const back = fmt.parseBackup(text);
ok('round trip parses', back.ok === true);
ok('round trip keeps rows', back.ok && back.backup.tables.touches.length === 1 && back.backup.tables.rituals[0].week === 1);
ok('round trip keeps settings', back.ok && back.backup.settings.clearance === true);
ok('round trip keeps guides', back.ok && back.backup.tables.guides.length === 1 && back.backup.tables.guides[0].dayN === 1);
ok('exportedAt kept', back.ok && back.backup.exportedAt === '2027-01-05T10:00:00.000Z');

// 2. rejections
ok('rejects non-JSON', fmt.parseBackup('nope').ok === false);
ok('rejects other app', fmt.parseBackup(JSON.stringify({ app: 'other', version: 1, tables: {} })).ok === false);
ok('rejects newer version', fmt.parseBackup(JSON.stringify({ app: 'sprint-command', version: 99, tables: {} })).ok === false);
ok('rejects missing id', fmt.parseBackup(JSON.stringify({ app: 'sprint-command', version: 1, tables: { touches: [{ updatedAt: 1 }] } })).ok === false);
ok('rejects missing updatedAt', fmt.parseBackup(JSON.stringify({ app: 'sprint-command', version: 1, tables: { money: [{ id: 'a' }] } })).ok === false);
ok('rituals need numeric week', fmt.parseBackup(JSON.stringify({ app: 'sprint-command', version: 1, tables: { rituals: [{ week: '1', updatedAt: 1 }] } })).ok === false);
ok('missing tables default to empty', (() => { const r = fmt.parseBackup(JSON.stringify({ app: 'sprint-command', version: 1, tables: {} })); return r.ok && r.backup.tables.money.length === 0; })());

// 3. merge rule
ok('isNewer: no existing row', fmt.isNewer(undefined, 5) === true);
ok('isNewer: incoming newer', fmt.isNewer(5, 6) === true);
ok('isNewer: equal is skipped', fmt.isNewer(5, 5) === false);
ok('isNewer: incoming older is skipped', fmt.isNewer(6, 5) === false);

// 4. local date vs the old UTC date at 00:30 Lagos time (23:30 UTC the day before)
const late = new Date('2027-01-04T23:30:00Z'); // 2027-01-05 00:30 in Lagos
ok('localIso uses the Lagos date', compute.localIso(late) === '2027-01-05', compute.localIso(late));
ok('old UTC method was a day behind (documents the bug)', late.toISOString().slice(0, 10) === '2027-01-04');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
