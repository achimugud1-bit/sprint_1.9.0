/**
 * Chat model for the Ask AI page — conversations, persistence, pure helpers.
 * Storage: localStorage (images are stripped on persist; they live in memory only).
 */

export interface AiToolChip {
  label: string;
  ok: boolean;
  detail?: string;
}

export interface AiMsg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  images?: string[]; // data-URLs — memory only, stripped on persist
  hadImages?: boolean; // Retain the fact of attachment so a retry doesn't silently omit it.
  ts: number;
  planId?: string; // a high-risk plan waiting for Approve or Cancel
  chips?: AiToolChip[]; // app-control actions executed for this reply
  error?: boolean;
  docs?: { name: string; text: string }[]; // attached files (text-extracted, wave 2)
}

export interface AiChat {
  id: string;
  title: string;
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
  messages: AiMsg[];
}

export interface AiStore {
  chats: AiChat[];
  activeId: string;
}

const LS_CHATS = 'sc.ai.chats.v2';
const LS_LEGACY = 'sc.ai.messages';
const MAX_CHATS = 40;
const MAX_MSGS = 200;

export function msgId(): string {
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function newChat(now = Date.now()): AiChat {
  return { id: `c${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`, title: 'New chat', createdAt: now, updatedAt: now, messages: [] };
}

/** Title from the first user message (pure). */
export function deriveTitle(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return 'New chat';
  return t.length > 42 ? `${t.slice(0, 41)}…` : t;
}

/** Newest activity first; pinned chats float to the top (pure). */
export function sortChats(chats: AiChat[]): AiChat[] {
  return [...chats].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt);
}

/** Case-insensitive search over titles and message text (pure). */
export function filterChats(chats: AiChat[], query: string): AiChat[] {
  const q = query.trim().toLowerCase();
  if (!q) return chats;
  return chats.filter(
    (c) =>
      c.title.toLowerCase().includes(q) ||
      c.messages.some((m) => m.text.toLowerCase().includes(q)),
  );
}

/** Persist shape: images removed (too big for localStorage) (pure). */
export function stripForPersist(store: AiStore): AiStore {
  return {
    activeId: store.activeId,
    chats: store.chats.slice(0, MAX_CHATS).map((c) => ({
      ...c,
      messages: c.messages.slice(-MAX_MSGS).map(stripMessageImages),
    })),
  };
}

/** Turn the pre-1.4.0 single-thread storage into the v2 store (pure). */
export function migrateLegacy(raw: string | null, now = Date.now()): AiStore | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { role: string; text: string }[];
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const chat = newChat(now);
    chat.title = deriveTitle(parsed.find((m) => m.role === 'user')?.text ?? '');
    chat.messages = parsed
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
      .map((m) => ({ id: msgId(), role: m.role as 'user' | 'assistant', text: m.text, ts: now }));
    chat.updatedAt = now;
    return { chats: [chat], activeId: chat.id };
  } catch {
    return null;
  }
}

export function loadAiStore(): AiStore {
  try {
    const raw = localStorage.getItem(LS_CHATS);
    if (raw) {
      const parsed = JSON.parse(raw) as AiStore;
      if (parsed && Array.isArray(parsed.chats) && parsed.chats.length > 0) {
        const activeId = parsed.chats.some((c) => c.id === parsed.activeId) ? parsed.activeId : parsed.chats[0].id;
        return { chats: sortChats(parsed.chats), activeId };
      }
    }
    const legacy = migrateLegacy(localStorage.getItem(LS_LEGACY));
    if (legacy) {
      saveAiStore(legacy);
      return legacy;
    }
  } catch { /* corrupted — start fresh */ }
  const chat = newChat();
  return { chats: [chat], activeId: chat.id };
}

export function saveAiStore(store: AiStore): void {
  try {
    localStorage.setItem(LS_CHATS, JSON.stringify(stripForPersist(store)));
  } catch { /* quota — keep running in memory */ }
}

export function activeChat(store: AiStore): AiChat {
  return store.chats.find((c) => c.id === store.activeId) ?? store.chats[0];
}

// ── wave 2 (1.4.1): sync-safe copies + change events ──────────────────────

/** One chat safe to upload to Supabase: images stripped, message cap kept. */
export function stripChatForSync(chat: AiChat): AiChat {
  return {
    ...chat,
    messages: chat.messages.slice(-MAX_MSGS).map(stripMessageImages),
  };
}

function stripMessageImages({ images, ...message }: AiMsg): AiMsg {
  return images?.length ? { ...message, hadImages: true } : message;
}

export function hasChatContent(text: string, images: number, documents: number): boolean {
  return Boolean(text.trim()) || images > 0 || documents > 0;
}

export function sameTranscript(current: AiMsg[] | undefined, expected: AiMsg[]): boolean {
  return !!current && current.length === expected.length
    && current.every((m, i) => m.id === expected[i].id && m.text === expected[i].text);
}

/** Notify listeners (the AI screen) that localStorage changed remotely. */
type Listener = () => void;
const listeners = new Set<Listener>();

export function onAiChatsChanged(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function emitAiChatsChanged(): void {
  listeners.forEach((cb) => { try { cb(); } catch { /* isolated */ } });
}
