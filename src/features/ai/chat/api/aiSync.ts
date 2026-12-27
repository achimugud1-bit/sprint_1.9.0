// Cross-device AI chat sync (wave 2): push chats to Supabase (`ai_chats`)
// through the shared outbox, merge remote rows back with per-chat
// last-write-wins, and broadcast changes so the AI screen re-renders.
//
// Only plain text travels: images are stripped before upload. One row per
// chat, keyed by chat id. Chats never sent before are seeded on sign-in via
// enqueueMissingLocal().

import { enqueue } from '../../../../lib/db';
import {
  loadAiStore, newChat, saveAiStore, stripChatForSync,
  emitAiChatsChanged, type AiChat, type AiMsg,
} from '../model/aiChat';

export type RemoteChatRow = {
  chatId: string;
  updatedAt: number;
  createdAt?: number;
  title: string;
  pinned: boolean;
  messages: AiMsg[];
};

/** Queue one chat for the next signed-in sync. */
export async function pushChat(chat: AiChat): Promise<void> {
  if (suppressPush || (!chat.messages.length && !chat.pinned && chat.title === 'New chat')) return;
  await enqueue('aiChats', 'upsert', chat.id, stripChatForSync(chat));
}

/** Queue a local chat deletion, including while offline. */
export async function pushChatDelete(chatId: string): Promise<void> {
  if (suppressPush) return;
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
export function applyRemoteChats(rows: RemoteChatRow[], deleted: ReadonlyMap<string, number> = new Map()): void {
  const store = loadAiStore();
  const survivors = store.chats.filter((chat) => chat.updatedAt > (deleted.get(chat.id) ?? -1));
  const { chats, changed } = mergeRemoteAiChats(survivors, rows);
  if (!changed && survivors.length === store.chats.length) return;
  const remaining = chats.length ? chats : [newChat()];
  withoutPush(() => saveAiStore({ chats: remaining, activeId: remaining.some((chat) => chat.id === store.activeId) ? store.activeId : remaining[0].id }));
  emitAiChatsChanged();
}

/** Local chats as outbox triples (sign-in backfill). */
export function localChatTriples(): { tbl: string; rowId: string; row: AiChat }[] {
  return loadAiStore().chats.filter((c) => c.messages.length || c.pinned).map((c) => ({ tbl: 'aiChats', rowId: c.id, row: stripChatForSync(c) }));
}
