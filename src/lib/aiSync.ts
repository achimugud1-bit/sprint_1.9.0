// Cross-device AI chat sync (wave 2): push chats to Supabase (`ai_chats`)
// through the shared outbox, merge remote rows back with per-chat
// last-write-wins, and broadcast changes so the AI screen re-renders.
//
// Only plain text travels: images are stripped before upload. One row per
// chat, keyed by chat id. Chats never sent before are seeded on sign-in via
// enqueueMissingLocal().

import { enqueue } from './db';
import { isConfigured } from './supabase';
import {
  loadAiStore, saveAiStore, stripChatForSync,
  emitAiChatsChanged, type AiChat, type AiMsg,
} from './aiChat';

export type RemoteChatRow = {
  chatId: string;
  updatedAt: number;
  createdAt?: number;
  title: string;
  pinned: boolean;
  messages: AiMsg[];
};

/** Queue one chat for upload (no-op when Supabase isn't configured). */
export async function pushChat(chat: AiChat): Promise<void> {
  if (!isConfigured() || suppressPush) return;
  await enqueue('aiChats', 'upsert', chat.id, stripChatForSync(chat));
}

/** Queue a local chat deletion (remote row goes away; other devices keep
 *  their copy until they delete it too — no tombstones in v1). */
export async function pushChatDelete(chatId: string): Promise<void> {
  if (!isConfigured() || suppressPush) return;
  await enqueue('aiChats', 'delete', chatId, { id: chatId });
}

// Applying a remote pull writes localStorage directly — never echo those
// writes back into the outbox (they're already on the server).
let suppressPush = false;
export function withoutPush<T>(fn: () => T): T {
  suppressPush = true;
  try { return fn(); } finally { suppressPush = false; }
}

/**
 * Merge remote rows into local chats, last-write-wins per chat by updatedAt.
 * Pure — unit-tested (adopt / replace / keep-local).
 */
export function mergeRemoteAiChats(
  local: AiChat[],
  remote: RemoteChatRow[],
): { chats: AiChat[]; changed: boolean } {
  const byId = new Map(local.map((c) => [c.id, c]));
  let changed = false;
  for (const row of remote) {
    const mine = byId.get(row.chatId);
    const incoming: AiChat = {
      id: row.chatId,
      title: row.title || 'Synced chat',
      pinned: row.pinned ?? false,
      createdAt: row.createdAt ?? row.updatedAt,
      updatedAt: row.updatedAt,
      messages: Array.isArray(row.messages) ? row.messages : [],
    };
    if (!mine) {
      byId.set(row.chatId, incoming); // adopt — chat exists on another device
      changed = true;
    } else if (incoming.updatedAt > mine.updatedAt) {
      byId.set(row.chatId, incoming); // remote newer — replace
      changed = true;
    }
    // local newer/equal — keep ours; the outbox will push it back
  }
  const merged = Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  return { chats: merged, changed };
}

/** Called by sync.ts after a remote pull of `ai_chats`. */
export function applyRemoteChats(rows: RemoteChatRow[]): void {
  const store = loadAiStore();
  const { chats, changed } = mergeRemoteAiChats(store.chats, rows);
  if (!changed) return;
  withoutPush(() => saveAiStore({ ...store, chats }));
  emitAiChatsChanged();
}

/** Local chats as outbox triples (sign-in backfill). */
export function localChatTriples(): { tbl: string; rowId: string; row: AiChat }[] {
  return loadAiStore().chats.map((c) => ({ tbl: 'aiChats', rowId: c.id, row: c }));
}
