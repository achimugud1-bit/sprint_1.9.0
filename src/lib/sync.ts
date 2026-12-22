import { db, enqueue, type OutboxRow } from './db';
import { currentUserId, getSupabase, isConfigured } from './supabase';
import { applyRemoteChats, localChatTriples, type RemoteChatRow } from './aiSync';
import type { AiMsg } from './aiChat';

/** Offline-first sync: outbox replay + realtime (Section 5). */

const TABLE_MAP: Record<string, string> = {
  taskCompletion: 'task_completion',
  touches: 'touches',
  money: 'money',
  rituals: 'rituals',
  evidence: 'evidence',
  settings: 'settings',
  guides: 'guides',
  aiChats: 'ai_chats',
};

function snakeRow(tbl: string, payload: Record<string, unknown>): Record<string, unknown> {
  if (tbl === 'taskCompletion') {
    return {
      task_id: payload.taskId, done: payload.done, done_at: payload.doneAt,
      updated_at: new Date(payload.updatedAt as number).toISOString(),
    };
  }
  if (tbl === 'touches') {
    return { ...payload, updated_at: new Date(payload.updatedAt as number).toISOString() };
  }
  if (tbl === 'money') {
    return { ...payload, updated_at: new Date(payload.updatedAt as number).toISOString() };
  }
  if (tbl === 'rituals') {
    return { ...payload, updated_at: new Date(payload.updatedAt as number).toISOString() };
  }
  if (tbl === 'settings') {
    return {
      clearance: payload.clearance, clearance_date: payload.clearanceDate,
      scenario: payload.scenario, folder_root_name: payload.rootName,
      folder_map: payload.folderMap, muted: payload.muted,
      updated_at: new Date().toISOString(),
    };
  }
  if (tbl === 'guides') {
    return {
      day_n: payload.dayN,
      title: payload.title,
      raw: payload.raw,
      sections: payload.sections,
      updated_at: new Date(payload.updatedAt as number).toISOString(),
    };
  }
  if (tbl === 'evidence') {
    return {
      id: payload.id, day_n: payload.dayN, task_id: payload.taskId, slot_id: payload.slotId,
      filename: payload.filename, target_path: payload.targetPath, storage_path: payload.storagePath,
      size: payload.size, mime: payload.mime, mode: payload.mode, filed: payload.filed,
      created_at: new Date(payload.createdAt as number).toISOString(),
      updated_at: new Date(payload.updatedAt as number).toISOString(),
    };
  }
  if (tbl === 'aiChats') {
    // payload is already image-stripped by stripChatForSync
    return {
      chat_id: payload.id, title: payload.title, pinned: Boolean(payload.pinned),
      messages: payload.messages,
      updated_at: new Date(payload.updatedAt as number).toISOString(),
    };
  }
  return payload;
}

export async function flushOutbox(): Promise<number> {
  const sb = getSupabase();
  if (!sb || !isConfigured()) return 0;
  const uid = await currentUserId();
  if (!uid) return 0;

  const pending = await db.outbox.where('synced').equals(0).sortBy('updatedAt');
  let pushed = 0;
  for (const item of pending as OutboxRow[]) {
    try {
      const payload = JSON.parse(item.payload);
      const table = TABLE_MAP[item.tbl];
      if (!table) {
        await markSynced(item.seq!);
        continue;
      }
      const body = { ...snakeRow(item.tbl, payload), user_id: uid };
      const error = item.op === 'delete'
        ? (await sb.from(table).delete().eq('user_id', uid).eq(
            item.tbl === 'settings' ? 'user_id'
              : item.tbl === 'rituals' ? 'week'
              : item.tbl === 'aiChats' ? 'chat_id' : 'id',
            item.tbl === 'settings' ? uid : payload.week ?? payload.id,
          )).error
        : (await sb.from(table).upsert(body)).error;
      if (!error) {
        await markSynced(item.seq!);
        pushed++;
      } else if (item.tbl === 'guides' || item.tbl === 'aiChats') {
        continue; // optional tables keep their own fate: if the remote table is
        // missing, retry later without blocking the core queue
        // (MIGRATION-1.2.0.sql / MIGRATION-1.4.0.sql)
      } else {
        break; // keep order; retry on next flush
      }
    } catch {
      break;
    }
  }
  return pushed;
}

async function markSynced(seq: number): Promise<void> {
  const row = await db.outbox.get(seq);
  if (row) await db.outbox.update(seq, { synced: true });
}

/** Pull remote rows into Dexie on startup / focus (last-write-wins). */
export async function pullRemote(): Promise<void> {
  const sb = getSupabase();
  if (!sb || !isConfigured()) return;
  const uid = await currentUserId();
  if (!uid) return;

  const pulls: [string, (rows: Record<string, unknown>[]) => Promise<void>][] = [
    ['task_completion', async (rows) => {
      for (const r of rows) {
        const local = await db.taskCompletion.get(String(r.task_id));
        const remoteAt = Date.parse(String(r.updated_at));
        if (!local || remoteAt > local.updatedAt) {
          await db.taskCompletion.put({
            taskId: String(r.task_id), done: Boolean(r.done),
            doneAt: r.done_at ? Date.parse(String(r.done_at)) : null, updatedAt: remoteAt,
          });
        }
      }
    }],
    ['touches', async (rows) => {
      for (const r of rows) {
        const local = await db.touches.get(String(r.id));
        const remoteAt = Date.parse(String(r.updated_at));
        if (!local || remoteAt > local.updatedAt) {
          await db.touches.put({
            id: String(r.id), date: String(r.date), channel: String(r.channel), target: String(r.target),
            observation: String(r.observation ?? ''), sent: Boolean(r.sent), reply: Boolean(r.reply),
            hired: Boolean(r.hired), amount: r.amount === null || r.amount === undefined ? null : Number(r.amount),
            received: Boolean(r.received), status: String(r.status), notes: String(r.notes ?? ''),
            updatedAt: remoteAt,
          });
        }
      }
    }],
    ['money', async (rows) => {
      for (const r of rows) {
        const local = await db.money.get(String(r.id));
        const remoteAt = Date.parse(String(r.updated_at));
        if (!local || remoteAt > local.updatedAt) {
          await db.money.put({
            id: String(r.id), job: String(r.job), platform: String(r.platform), gross: Number(r.gross),
            feePct: Number(r.fee_pct), net: Number(r.net),
            deliveredDate: (r.delivered_date as string) ?? null,
            receivedDate: (r.received_date as string) ?? null,
            status: String(r.status), notes: String(r.notes ?? ''), updatedAt: remoteAt,
          });
        }
      }
    }],
    ['rituals', async (rows) => {
      for (const r of rows) {
        const remoteAt = Date.parse(String(r.updated_at));
        const local = await db.rituals.get(Number(r.week));
        if (!local || remoteAt > local.updatedAt) {
          await db.rituals.put({
            week: Number(r.week), touchesCount: Number(r.touches_count), repliesCount: Number(r.replies_count),
            hiresCount: Number(r.hires_count), receivedTotal: Number(r.received_total),
            workedMost: String(r.worked_most ?? ''), wastedMost: String(r.wasted_most ?? ''),
            nextChannelMix: String(r.next_channel_mix ?? ''), updatedAt: remoteAt,
          });
        }
      }
    }],
    ['guides', async (rows) => {
      for (const r of rows) {
        const remoteAt = Date.parse(String(r.updated_at));
        const local = await db.guides.get(Number(r.day_n));
        if (!local || remoteAt > local.updatedAt) {
          await db.guides.put({
            dayN: Number(r.day_n),
            title: String(r.title ?? 'Guide'),
            raw: String(r.raw ?? ''),
            sections: Array.isArray(r.sections)
              ? (r.sections as { id: string; title: string; body: string; taskId?: string }[])
              : [],
            updatedAt: remoteAt,
          });
        }
      }
    }],
    ['evidence', async (rows) => {
      for (const r of rows) {
        const remoteAt = Date.parse(String(r.updated_at));
        const local = await db.evidence.get(String(r.id));
        if (!local || remoteAt > local.updatedAt) {
          await db.evidence.put({
            id: String(r.id), dayN: Number(r.day_n), taskId: String(r.task_id), slotId: String(r.slot_id),
            filename: String(r.filename), targetPath: String(r.target_path),
            storagePath: (r.storage_path as string) ?? null, size: Number(r.size ?? 0),
            mime: String(r.mime ?? ''), mode: (r.mode as 'folder' | 'queue' | 'download') ?? 'download',
            filed: Boolean(r.filed), createdAt: Date.parse(String(r.created_at)) || remoteAt,
            updatedAt: remoteAt,
          });
        }
      }
    }],
    ['ai_chats', async (rows) => {
      const remote: RemoteChatRow[] = rows.map((r) => ({
        chatId: String(r.chat_id),
        updatedAt: Date.parse(String(r.updated_at)),
        createdAt: Date.parse(String(r.created_at)) || undefined,
        title: String(r.title ?? 'Synced chat'),
        pinned: Boolean(r.pinned),
        messages: Array.isArray(r.messages) ? (r.messages as AiMsg[]) : [],
      }));
      applyRemoteChats(remote); // merge LWW + notify the AI screen (aiSync)
    }],
  ];

  for (const [table, apply] of pulls) {
    const { data } = await sb.from(table).select('*').eq('user_id', uid);
    if (data) await apply(data as Record<string, unknown>[]);
  }
}

/**
 * Queue every local row that has never been queued (data made before the cloud
 * was configured, or imported from a backup). Safe to call on every sign-in.
 */
export async function enqueueMissingLocal(): Promise<void> {
  if (!isConfigured()) return;
  const [tc, touches, money, rituals, evidence, guides] = await Promise.all([
    db.taskCompletion.toArray(),
    db.touches.toArray(),
    db.money.toArray(),
    db.rituals.toArray(),
    db.evidence.toArray(),
    db.guides.toArray(),
  ]);
  type Triple = { tbl: string; rowId: string; row: unknown };
  const triples: Triple[] = [
    ...tc.map((r) => ({ tbl: 'taskCompletion', rowId: r.taskId, row: r })),
    ...touches.map((r) => ({ tbl: 'touches', rowId: r.id, row: r })),
    ...money.map((r) => ({ tbl: 'money', rowId: r.id, row: r })),
    ...rituals.map((r) => ({ tbl: 'rituals', rowId: String(r.week), row: r })),
    ...evidence.map((r) => ({ tbl: 'evidence', rowId: r.id, row: r })),
    ...guides.map((r) => ({ tbl: 'guides', rowId: String(r.dayN), row: r })),
  ];
  for (const t of localChatTriples()) triples.push({ tbl: t.tbl, rowId: t.rowId, row: t.row });
  const queued = await db.outbox.toArray();
  for (const t of triples) {
    if (!queued.some((q) => q.tbl === t.tbl && q.rowId === t.rowId)) {
      await enqueue(t.tbl, 'upsert', t.rowId, t.row);
    }
  }
  const kv = await db.kv.get('settings');
  if (kv && !queued.some((q) => q.tbl === 'settings')) {
    await enqueue('settings', 'upsert', 'settings', kv.value);
  }
}

let unsub: (() => void) | null = null;

/** Realtime subscription (Section 5.4). */
export function subscribeRemote(onChange: () => void): void {
  const sb = getSupabase();
  if (!sb || !isConfigured() || unsub) return;
  const channel = sb
    .channel('sc-changes')
    .on('postgres_changes', { event: '*', schema: 'public' }, () => onChange())
    .subscribe();
  unsub = () => {
    void sb.removeChannel(channel);
  };
}

export function stopSubscription(): void {
  unsub?.();
  unsub = null;
}

/** Wire online/focus replay. Returns a cleanup function. */
export function startSyncLoop(onPulled: () => void): () => void {
  const replay = () => {
    void flushOutbox().then(() => pullRemote()).then(onPulled);
  };
  window.addEventListener('online', replay);
  window.addEventListener('focus', replay);
  const timer = window.setInterval(replay, 60_000);
  subscribeRemote(onPulled);
  replay();
  return () => {
    window.removeEventListener('online', replay);
    window.removeEventListener('focus', replay);
    window.clearInterval(timer);
    stopSubscription();
  };
}
