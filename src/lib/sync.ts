import type { RealtimeChannel } from '@supabase/supabase-js';
import { db, enqueue, newId, type EvidenceRow, type OutboxRow } from './db';
import { assertCloudSyncContextCurrent, CloudSyncError, getCloudSyncContext, getSupabaseConfigurationError, isConfigured } from './supabase';
import { applyRemoteChats, localChatTriples, type RemoteChatRow } from './aiSync';
import type { AiMsg } from './aiChat';
import { autoFilePendingUploads } from './fileQueue';
import { CLOUD_TABLES, evidenceObjectPath, hasCloudTable, matchesEvidenceVersion, revisionTime, toCloudRecord, type LocalSyncTable } from './syncRecords';
import STARTER_GUIDE from '../data/guideDay1.md?raw';

type Cloud = NonNullable<Awaited<ReturnType<typeof getCloudSyncContext>>>;
type Row = Record<string, unknown>;
type State = 'idle' | 'syncing' | 'ok' | 'offline' | 'signed-out' | 'error';
export interface SyncReport {
  state: State;
  pending: number;
  uploaded: number;
  pushed: number;
  lastSuccess: number | null;
  message?: string;
}

let generation = 0;
let status: SyncReport = { state: 'idle', pending: 0, uploaded: 0, pushed: 0, lastSuccess: null };
let active: Promise<SyncReport> | null = null;
let seededScope: string | undefined;
let realtime: { client: Cloud['client']; channel: RealtimeChannel; scope: string } | null = null;
let scheduleRemote: (() => void) | undefined;
const listeners = new Set<() => void>();

export function getSyncStatus(): SyncReport { return status; }
export function subscribeSyncStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish(next: SyncReport): SyncReport {
  status = next;
  listeners.forEach((listener) => listener());
  return next;
}
function stopRealtime() {
  const previous = realtime;
  realtime = null;
  if (previous) void previous.client.removeChannel(previous.channel).catch(() => {});
}
export function invalidateSync(): void {
  generation += 1;
  active = null;
  seededScope = undefined;
  stopRealtime();
  publish({ state: 'idle', pending: 0, uploaded: 0, pushed: 0, lastSuccess: null });
}

const queued = () => db.outbox.filter((row) => !row.synced).toArray();
const keyOf = (row: Pick<OutboxRow, 'tbl' | 'rowId'>) => `${row.tbl}\n${row.rowId}`;
const key = (tbl: string, id: string | number) => keyOf({ tbl, rowId: String(id) });

class SyncIssue extends Error {}
function checkSetupError(error: { code?: string } | null): void {
  if (!error) return;
  if (['42P01', 'PGRST205', 'PGRST202'].includes(error.code ?? '')) {
    throw new SyncIssue('Cloud tables need setup. Run the Sprint Command 1.9.2 SQL migration in Supabase.');
  }
  throw new SyncIssue('Could not read the cloud sync tables. Check project access and your connection.');
}

async function seedLocalRows(): Promise<void> {
  await db.transaction('rw', [db.taskCompletion, db.touches, db.money, db.rituals, db.evidence, db.blobs, db.guides, db.kv, db.outbox], async () => {
    const known = new Set((await db.outbox.toArray()).map(keyOf));
    const seed = async (tbl: string, id: string | number, row: unknown) => {
      if (!known.has(key(tbl, id))) await enqueue(tbl, 'upsert', String(id), row);
    };
    for (const row of await db.taskCompletion.toArray()) await seed('taskCompletion', row.taskId, row);
    for (const row of await db.touches.toArray()) await seed('touches', row.id, row);
    for (const row of await db.money.toArray()) await seed('money', row.id, row);
    for (const row of await db.rituals.toArray()) await seed('rituals', row.week, row);
    for (const row of await db.evidence.toArray()) {
      // A portable backup may contain just evidence metadata. Don't seed a
      // write for bytes we don't have: the matching account can still pull its file.
      if (row.storagePath || matchesEvidenceVersion(row, await db.blobs.get(row.id))) await seed('evidence', row.id, row);
    }
    for (const row of await db.guides.toArray()) await seed('guides', row.dayN, row);
    for (const row of localChatTriples()) await seed(row.tbl, row.rowId, row.row);
    const settings = await db.kv.get('settings');
    if (settings && ![...known].some((name) => name.startsWith('settings\n'))) {
      const updatedAt = (await db.kv.get('syncSettingsAt'))?.value;
      await seed('settings', 'me', { ...settings.value as Row, updatedAt: typeof updatedAt === 'number' ? updatedAt : 0 });
    }
  });
}

async function uploadEvidence(row: EvidenceRow, cloud: Cloud, guard: () => void): Promise<EvidenceRow> {
  if (row.storagePath?.startsWith(`${cloud.uid}/`)) return row;
  if (row.storagePath) throw new SyncIssue('An evidence file belongs to a different cloud account. Reattach it locally.');
  const prepared = await db.transaction('rw', db.evidence, db.blobs, async () => {
    guard();
    const current = await db.evidence.get(row.id);
    const blob = await db.blobs.get(row.id);
    if (current?.updatedAt !== row.updatedAt || current.storagePath !== row.storagePath) throw new SyncIssue('An evidence file changed during sync. It will retry.');
    if (!matchesEvidenceVersion(row, blob)) return null;
    const objectId = blob.objectId ?? newId();
    if (!blob.objectId) await db.blobs.update(row.id, { objectId });
    return { objectId, data: blob.data };
  });
  if (!prepared) {
    // An old laptop record may refer to a file already filed before blob retention was added.
    if (row.filed) return row;
    throw new SyncIssue('An evidence file is missing locally. Reattach it to its evidence slot.');
  }
  guard();
  const path = evidenceObjectPath(cloud.uid, row, prepared.objectId);
  const { error } = await cloud.client.storage.from('evidence').upload(path, prepared.data, {
    upsert: true, contentType: row.mime,
  });
  guard();
  if (error) throw new SyncIssue('A file upload is waiting. Check the connection and access to the private evidence bucket.');
  return db.transaction('rw', db.evidence, db.blobs, async () => {
    guard();
    const current = await db.evidence.get(row.id);
    const blob = await db.blobs.get(row.id);
    guard();
    if (!current || current.updatedAt !== row.updatedAt || !matchesEvidenceVersion(current, blob) || blob.objectId !== prepared.objectId) {
      throw new SyncIssue('An evidence file changed during upload. The newer version is still queued.');
    }
    const uploaded = { ...current, storagePath: path };
    await db.evidence.put(uploaded);
    return uploaded;
  });
}

const PK: Record<LocalSyncTable, string> = {
  taskCompletion: 'user_id,task_id', touches: 'id', money: 'id', rituals: 'user_id,week',
  evidence: 'user_id,id', settings: 'user_id', guides: 'user_id,day_n', aiChats: 'user_id,chat_id',
};

async function pushPending(cloud: Cloud, guard: () => void, counts: Pick<SyncReport, 'pushed' | 'uploaded'>): Promise<string[]> {
  const groups = new Map<string, OutboxRow[]>();
  for (const item of (await queued()).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))) {
    // Older builds used both `me` and `settings` for this single per-user row.
    const group = item.tbl === 'settings' ? key('settings', 'me') : keyOf(item);
    const list = groups.get(group) ?? [];
    list.push(item);
    groups.set(group, list);
  }
  const issues = new Set<string>();
  for (const items of groups.values()) {
    const item = items[items.length - 1];
    if (!hasCloudTable(item.tbl)) { issues.add('One saved change uses an unknown table. It was kept on the device.'); continue; }
    const table = CLOUD_TABLES[item.tbl];
    try {
      guard();
      if (item.op === 'delete') {
        const { error } = await cloud.client.rpc('sc_delete_row', {
          p_table: table, p_id: item.rowId, p_updated_at: new Date(item.updatedAt).toISOString(),
        });
        if (error) throw new SyncIssue(`A delete in ${table} is waiting to sync.`);
      } else if (item.op === 'upsert') {
        let payload = JSON.parse(item.payload) as Row;
        if (item.tbl === 'evidence') {
          const row = await db.evidence.get(item.rowId);
          if (!row) throw new SyncIssue('Evidence changed before it could sync. Try again.');
          const prepared = await uploadEvidence(row, cloud, guard);
          if (!row.storagePath && prepared.storagePath) counts.uploaded += 1;
          payload = { ...prepared };
        }
        if (item.tbl === 'guides' && payload.dayN === 1 && payload.raw === STARTER_GUIDE) {
          payload = { ...payload, updatedAt: 0 }; // Also protect older installs that stamped the unchanged bundled guide as new.
        }
        guard();
        const { error } = await cloud.client.from(table).upsert(
          { ...toCloudRecord(item.tbl, payload, item.updatedAt), user_id: cloud.uid },
          { onConflict: PK[item.tbl] },
        );
        if (error) throw new SyncIssue(`Could not sync ${table}. Check the cloud setup and retry.`);
      } else {
        throw new SyncIssue('One saved change has an unknown operation. It was kept on the device.');
      }
      guard();
      await db.transaction('rw', db.outbox, async () => {
        guard();
        // Keep the latest successful entry as a backfill marker, not every historic edit.
        for (const older of items.slice(0, -1)) if (older.seq !== undefined) await db.outbox.delete(older.seq);
        if (item.seq !== undefined) await db.outbox.update(item.seq, { synced: true });
      });
      counts.pushed += 1;
    } catch (error) {
      guard(); // Abort a stale run rather than continuing under a different configuration.
      issues.add(error instanceof SyncIssue ? error.message : `Could not sync ${table}. The change remains on this device.`);
    }
  }
  return [...issues];
}

async function readRows(cloud: Cloud, table: string, columns: string[], guard: () => void): Promise<Row[]> {
  const rows: Row[] = [];
  const pageSize = 200;
  for (let start = 0; ; start += pageSize) {
    guard();
    let query = cloud.client.from(table).select('*').eq('user_id', cloud.uid);
    for (const col of columns) query = query.order(col);
    const { data, error } = await query.range(start, start + pageSize - 1);
    guard();
    checkSetupError(error);
    if (!data?.length) return rows;
    rows.push(...data as Row[]);
    if (data.length < pageSize) return rows;
  }
}

async function pullRows(cloud: Cloud, guard: () => void): Promise<void> {
  const read = (table: string, ...columns: string[]) => readRows(cloud, table, columns, guard);
  const tables = [
    ['task_completion', 'task_id'], ['touches', 'id'], ['money', 'id'], ['rituals', 'week'],
    ['evidence', 'id'], ['settings', 'user_id'], ['guides', 'day_n'], ['ai_chats', 'chat_id'],
    ['sync_tombstones', 'table_name', 'row_id'],
  ] as const;
  const [tasks, touches, money, rituals, evidence, settings, guides, chats, deletions] = await Promise.all(
    tables.map(([table, ...order]) => read(table, ...order)),
  );
  const tombstones = new Map(deletions.map((r) => [key(String(r.table_name), String(r.row_id)), revisionTime(r.updated_at)]));
  let pending = new Set<string>();
  const canApply = (tbl: LocalSyncTable, id: string | number, row: Row, localAt = -1) => {
    const remoteAt = revisionTime(row.updated_at);
    return !pending.has(key(tbl, id)) && remoteAt > localAt && remoteAt > (tombstones.get(key(CLOUD_TABLES[tbl], id)) ?? -1);
  };
  await db.transaction('rw', [db.taskCompletion, db.touches, db.money, db.rituals, db.evidence, db.guides, db.kv, db.outbox], async () => {
    guard();
    pending = new Set((await queued()).map((item) => item.tbl === 'settings' ? key('settings', 'me') : keyOf(item)));
    for (const r of tasks) {
      const taskId = String(r.task_id), local = await db.taskCompletion.get(taskId);
      if (canApply('taskCompletion', taskId, r, local?.updatedAt)) await db.taskCompletion.put({ taskId, done: Boolean(r.done), doneAt: r.done_at ? revisionTime(r.done_at) : null, updatedAt: revisionTime(r.updated_at) });
    }
    for (const r of touches) {
      const id = String(r.id), local = await db.touches.get(id);
      if (canApply('touches', id, r, local?.updatedAt)) await db.touches.put({
        id, date: String(r.date), channel: String(r.channel), target: String(r.target ?? ''), observation: String(r.observation ?? ''),
        sent: Boolean(r.sent), reply: Boolean(r.reply), hired: Boolean(r.hired), amount: r.amount == null ? null : Number(r.amount),
        received: Boolean(r.received), status: String(r.status), notes: String(r.notes ?? ''), updatedAt: revisionTime(r.updated_at),
      });
    }
    for (const r of money) {
      const id = String(r.id), local = await db.money.get(id);
      if (canApply('money', id, r, local?.updatedAt)) await db.money.put({
        id, job: String(r.job), platform: String(r.platform), gross: Number(r.gross), feePct: Number(r.fee_pct), net: Number(r.net),
        deliveredDate: (r.delivered_date as string | null) ?? null, receivedDate: (r.received_date as string | null) ?? null, status: String(r.status),
        notes: String(r.notes ?? ''), updatedAt: revisionTime(r.updated_at),
      });
    }
    for (const r of rituals) {
      const week = Number(r.week), local = await db.rituals.get(week);
      if (canApply('rituals', week, r, local?.updatedAt)) await db.rituals.put({
        week, touchesCount: Number(r.touches_count), repliesCount: Number(r.replies_count), hiresCount: Number(r.hires_count),
        receivedTotal: Number(r.received_total), workedMost: String(r.worked_most ?? ''), wastedMost: String(r.wasted_most ?? ''),
        nextChannelMix: String(r.next_channel_mix ?? ''), updatedAt: revisionTime(r.updated_at),
      });
    }
    for (const r of guides) {
      const dayN = Number(r.day_n), local = await db.guides.get(dayN);
      const localAt = dayN === 1 && local?.raw === STARTER_GUIDE ? 0 : local?.updatedAt;
      if (canApply('guides', dayN, r, localAt)) await db.guides.put({
        dayN, title: String(r.title ?? 'Guide'), raw: String(r.raw ?? ''),
        sections: Array.isArray(r.sections) ? r.sections as { id: string; title: string; body: string; taskId?: string }[] : [],
        updatedAt: revisionTime(r.updated_at),
      });
    }
    for (const r of evidence) {
      const id = String(r.id), local = await db.evidence.get(id);
      const readyPath = typeof r.storage_path === 'string' && r.storage_path.startsWith(`${cloud.uid}/`) ? r.storage_path : null;
      const uploadCompleted = local && !local.storagePath && readyPath && local.updatedAt === revisionTime(r.updated_at)
        && !pending.has(key('evidence', id)) && local.updatedAt > (tombstones.get(key('evidence', id)) ?? -1);
      if (canApply('evidence', id, r, local?.updatedAt) || uploadCompleted) await db.evidence.put({
        id, dayN: Number(r.day_n), taskId: String(r.task_id ?? ''), slotId: String(r.slot_id), filename: String(r.filename),
        targetPath: String(r.target_path), storagePath: readyPath,
        size: Number(r.size ?? 0), mime: String(r.mime ?? ''), mode: (r.mode as EvidenceRow['mode']) ?? 'queue',
        filed: Boolean(r.filed), createdAt: Math.max(revisionTime(r.created_at), 0), updatedAt: revisionTime(r.updated_at),
      });
    }
    for (const r of deletions) {
      const table = String(r.table_name), id = String(r.row_id), at = revisionTime(r.updated_at);
      const target = table === 'touches' ? db.touches : table === 'money' ? db.money : table === 'evidence' ? db.evidence : null;
      const existing = target && await target.get(id);
      if (target && existing && at >= existing.updatedAt && !pending.has(key(table, id))) await target.delete(id);
      // Do not delete locally filed copies or blobs as a side effect of a remote deletion.
    }
    const r = settings[0];
    if (r) {
      const stamp = (await db.kv.get('syncSettingsAt'))?.value;
      if (canApply('settings', 'me', r, typeof stamp === 'number' ? stamp : -1)) {
        const current = await db.kv.get('settings');
        await db.kv.put({ key: 'settings', value: { ...current?.value as Row,
          clearance: Boolean(r.clearance), clearanceDate: (r.clearance_date as string | null) ?? null,
          scenario: r.scenario === 'A' || r.scenario === 'C' ? r.scenario : 'B', muted: Boolean(r.muted),
        } });
        await db.kv.put({ key: 'syncSettingsAt', value: revisionTime(r.updated_at) });
      }
    }
    guard();
  });
  guard();
  const localPending = new Set((await queued()).map(keyOf));
  guard();
  const live: RemoteChatRow[] = chats.flatMap((r) => {
    const chatId = String(r.chat_id), updatedAt = revisionTime(r.updated_at);
    if (localPending.has(key('aiChats', chatId)) || updatedAt <= (tombstones.get(key('ai_chats', chatId)) ?? -1)) return [];
    return [{ chatId, updatedAt, createdAt: Math.max(revisionTime(r.created_at), 0),
      title: String(r.title ?? 'Synced chat'), pinned: Boolean(r.pinned), messages: Array.isArray(r.messages) ? r.messages as AiMsg[] : [] }];
  });
  const deletedChats = new Map(deletions.filter((r) => r.table_name === 'ai_chats' && !localPending.has(key('aiChats', String(r.row_id))))
    .map((r) => [String(r.row_id), revisionTime(r.updated_at)]));
  applyRemoteChats(live, deletedChats);
}

function subscribeRealtime(cloud: Cloud) {
  if (!scheduleRemote || realtime?.scope === cloud.scope) return;
  stopRealtime();
  const channel = cloud.client.channel('sprint-sync');
  for (const table of [...Object.values(CLOUD_TABLES), 'sync_tombstones']) {
    channel.on('postgres_changes', { event: '*', schema: 'public', table, filter: `user_id=eq.${cloud.uid}` }, () => scheduleRemote?.());
  }
  channel.subscribe();
  realtime = { channel, client: cloud.client, scope: cloud.scope };
}

export async function runSync(): Promise<SyncReport> {
  if (active) return active;
  const runGeneration = generation;
  const fresh = () => runGeneration === generation;
  const counts = { pending: 0, uploaded: 0, pushed: 0 };
  const finish = (state: State, message?: string) => fresh() ? publish({
    ...counts, state, lastSuccess: state === 'ok' ? Date.now() : status.lastSuccess, message,
  }) : status;
  const operation = async () => {
    try {
      counts.pending = (await queued()).length;
      if (!fresh()) return status;
      const invalidConfig = getSupabaseConfigurationError();
      if (invalidConfig) return finish('error', invalidConfig);
      if (!isConfigured()) return finish('idle');
      if (!navigator.onLine) return finish('offline', 'You’re offline. Changes are saved on this device.');
      publish({ ...status, ...counts, state: 'syncing', message: undefined });
      const cloud = await getCloudSyncContext();
      if (!fresh()) return status;
      if (!cloud) return finish('signed-out', 'Sign in on both devices to sync.');
      const guard = () => {
        if (!fresh()) throw new SyncIssue('Cloud connection changed.');
        assertCloudSyncContextCurrent(cloud);
      };
      guard();
      const probe = await cloud.client.from('sync_tombstones').select('row_id').eq('user_id', cloud.uid).limit(1);
      guard();
      checkSetupError(probe.error);
      if (seededScope !== cloud.scope) {
        await seedLocalRows();
        guard();
        seededScope = cloud.scope;
      }
      const issues = await pushPending(cloud, guard, counts);
      await pullRows(cloud, guard);
      const localSettings = (await db.kv.get('settings'))?.value as { folderMap?: Record<string, string> } | undefined;
      guard();
      const filed = await autoFilePendingUploads(localSettings?.folderMap ?? {});
      guard();
      counts.pending = (await queued()).length;
      if (filed?.errors.length) issues.push('Some evidence reached the web but could not be written into the linked folder. See Evidence.');
      subscribeRealtime(cloud);
      return issues.length ? finish('error', issues[0]) : finish('ok');
    } catch (error) {
      if (!fresh()) return status;
      try { counts.pending = (await queued()).length; } catch { /* keep earlier count */ }
      return finish(navigator.onLine ? 'error' : 'offline',
        error instanceof SyncIssue || error instanceof CloudSyncError ? error.message : 'Sync failed. Pending changes are still on this device.');
    }
  };
  const request = operation().finally(() => { if (active === request) active = null; });
  active = request;
  return request;
}

export function startSyncLoop(onReport: (report: SyncReport) => void): () => void {
  let timer = 0;
  let stopped = false;
  const replay = () => {
    if (stopped) return;
    // If a change arrived near the end of a run, check again after that run has settled.
    const running = active;
    if (running) void running.then(() => { if (!stopped) void runSync(); });
    else void runSync();
  };
  const schedule = () => { window.clearTimeout(timer); timer = window.setTimeout(replay, 650); };
  const removeStatus = subscribeSyncStatus(() => { if (!stopped) onReport(getSyncStatus()); });
  scheduleRemote = schedule;
  for (const event of ['online', 'offline', 'focus', 'sc:outbox']) window.addEventListener(event, schedule);
  const tick = window.setInterval(replay, 60_000);
  return () => {
    stopped = true;
    removeStatus();
    for (const event of ['online', 'offline', 'focus', 'sc:outbox']) window.removeEventListener(event, schedule);
    window.clearTimeout(timer);
    window.clearInterval(tick);
    if (scheduleRemote === schedule) { scheduleRemote = undefined; stopRealtime(); }
  };
}
