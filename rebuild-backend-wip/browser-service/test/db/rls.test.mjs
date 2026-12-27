// RLS isolation against a real local Postgres, using the existing WP1 migrations (fixtures/, pinned by SHA-256).
// Roles and auth.uid() mirror Supabase: requests run as `authenticated` with the user's JWT subject.
// Nothing here touches a live Supabase project.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const binDir = join(here, 'node_modules', '@embedded-postgres', 'linux-x64', 'native', 'bin');
const PORT = 54329 + Math.floor(Math.random() * 500);
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const MIGRATIONS = [
  '20261227_browser_sessions.sql',
  '20261227_browser_sessions_grants_rls_hardening.sql',
];

let dataDir; let sockDir; let admin;

const sh = (cmd, args) => execFileSync(join(binDir, cmd), args, { stdio: 'pipe' });

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'sc-pg-data-'));
  sockDir = mkdtempSync(join(tmpdir(), 'sc-pg-sock-'));
  sh('initdb', ['-D', dataDir, '-U', 'postgres', '--auth=trust', '-E', 'UTF8']);
  sh('pg_ctl', ['-D', dataDir, '-o', `-p ${PORT} -k ${sockDir} -h 127.0.0.1`, '-l', join(sockDir, 'pg.log'), '-w', 'start']);
  admin = new pg.Client({ host: '127.0.0.1', port: PORT, user: 'postgres', database: 'postgres' });
  await admin.connect();
  // Supabase-shaped environment: roles, auth schema and auth.uid().
  await admin.query(`
    create role anon nologin;
    create role authenticated nologin;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema public to anon, authenticated;
    grant usage on schema auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    insert into auth.users (id) values ('${A}'), ('${B}');
  `);
  for (const file of MIGRATIONS) {
    await admin.query(readFileSync(join(here, 'fixtures', file), 'utf8'));
  }
  // Two owners, one session each, inserted as the table owner (bypasses RLS on purpose for setup).
  await admin.query(`
    insert into public.browser_sessions (session_id, user_id, status) values
      ('sess-a', '${A}', 'active'),
      ('sess-b', '${B}', 'active');
  `);
});

after(async () => {
  await admin?.end().catch(() => {});
  try { sh('pg_ctl', ['-D', dataDir, '-m', 'fast', 'stop']); } catch { /* already stopped */ }
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  if (sockDir) rmSync(sockDir, { recursive: true, force: true });
});

/** Runs fn inside a transaction as the given role and user, then rolls back. */
async function as(role, uid, fn) {
  const c = new pg.Client({ host: '127.0.0.1', port: PORT, user: 'postgres', database: 'postgres' });
  await c.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${role}`);
    if (uid) await c.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]);
    return await fn(c);
  } finally {
    await c.query('rollback').catch(() => {});
    await c.end();
  }
}

test('an owner sees only their own registry rows', async () => {
  const rows = await as('authenticated', A, (c) => c.query('select session_id from public.browser_sessions order by session_id'));
  assert.deepEqual(rows.rows.map((r) => r.session_id), ['sess-a']);
});

test('the other owner sees only their own rows', async () => {
  const rows = await as('authenticated', B, (c) => c.query('select session_id from public.browser_sessions'));
  assert.deepEqual(rows.rows.map((r) => r.session_id), ['sess-b']);
});

test('an authenticated request with no user identity sees nothing', async () => {
  const rows = await as('authenticated', null, (c) => c.query('select session_id from public.browser_sessions'));
  assert.equal(rows.rowCount, 0);
});

test('an owner cannot insert a row for another user (RLS with-check)', async () => {
  await assert.rejects(as('authenticated', A, (c) => c.query(
    `insert into public.browser_sessions (session_id, user_id, status) values ('sess-x', $1, 'active')`, [B],
  )), (e) => e.code === '42501');
});

test('an owner can register their own session', async () => {
  const r = await as('authenticated', A, (c) => c.query(
    `insert into public.browser_sessions (session_id, user_id, status) values ('sess-new', $1, 'active')`, [A],
  ));
  assert.equal(r.rowCount, 1);
});

test('an owner cannot change another user\'s row: the update touches zero rows', async () => {
  // The registry adapter treats a zero-row PATCH as "not owned" and fails closed.
  const r = await as('authenticated', A, (c) => c.query(
    `update public.browser_sessions set status = 'stopped' where user_id = $1 and session_id = 'sess-b' returning session_id`, [B],
  ));
  assert.equal(r.rowCount, 0);
});

test('an owner can update their own row', async () => {
  const r = await as('authenticated', A, (c) => c.query(
    `update public.browser_sessions set status = 'stopping' where user_id = $1 and session_id = 'sess-a' returning session_id`, [A],
  ));
  assert.equal(r.rowCount, 1);
});

test('delete is not granted to the registry role, so rows cannot be removed by the service', async () => {
  await assert.rejects(as('authenticated', A, (c) => c.query('delete from public.browser_sessions')), (e) => e.code === '42501');
});

test('the anon role has no access to the registry at all', async () => {
  await assert.rejects(as('anon', null, (c) => c.query('select session_id from public.browser_sessions')), (e) => e.code === '42501');
});

test('the status constraint rejects values outside the contract states', async () => {
  await assert.rejects(as('authenticated', A, (c) => c.query(
    `insert into public.browser_sessions (session_id, user_id, status) values ('sess-bad', $1, 'ended')`, [A],
  )), (e) => e.code === '23514');
});

test('the migrations can be re-applied safely (idempotent)', async () => {
  for (const file of MIGRATIONS) {
    await admin.query(readFileSync(join(here, 'fixtures', file), 'utf8'));
  }
  const r = await admin.query('select count(*)::int as n from public.browser_sessions');
  assert.ok(r.rows[0].n >= 2);
});
