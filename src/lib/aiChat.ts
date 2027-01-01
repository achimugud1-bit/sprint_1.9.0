/**
 * Chat model for the Ask AI page — conversations, persistence, pure helpers.
 * Storage: localStorage (images are stripped on persist; they live in memory only).
 */

import type { ChatMsg, ContentPart } from './groq';
import { GROQ_VISION_MODEL_ID, imageLimitFor } from './imageBudget.ts';

export interface AiToolChip {
  label: string;
  ok: boolean;
  detail?: string;
}

import type { ResearchSource } from './research';
import type { TaskPlan } from './taskPlan';

export interface AiMsg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  images?: string[]; // data-URLs — memory only, stripped on persist
  hadImages?: boolean; // Retain the fact of attachment so a retry doesn't silently omit it.
  ts: number;
  planId?: string; // a high-risk plan waiting for Approve or Cancel
  // A task plan for a complex request: proposed, approved, followed, and shown with its progress.
  plan?: TaskPlan;
  chips?: AiToolChip[]; // app-control actions executed for this reply
  error?: boolean;
  docs?: { name: string; text: string }[]; // attached files (text-extracted, wave 2)
  // Research sources known to this chat up to and including this reply (ids are stable). Kept apart from the text.
  sources?: ResearchSource[];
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
export const MAX_CHATS = 40;
export const MAX_MSGS = 200;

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

export function saveAiStore(store: AiStore): boolean {
  try {
    localStorage.setItem(LS_CHATS, JSON.stringify(stripForPersist(store)));
    return true;
  } catch { return false; /* quota — keep running in memory */ }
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

function sameList<T>(a: T[] | undefined, b: T[] | undefined, same: (left: T, right: T) => boolean): boolean {
  return a === b || ((a?.length ?? 0) === (b?.length ?? 0) && (!a?.length || a.every((item, i) => same(item, b![i]))));
}

/** Compare persisted fields too: an approval/receipt edit must not be rolled back by a late reply. */
export function sameTranscript(current: readonly AiMsg[] | undefined, expected: readonly AiMsg[]): boolean {
  return !!current && current.length === expected.length && current.every((m, i) => {
    const other = expected[i];
    return m === other || (m.id === other.id && m.role === other.role && m.ts === other.ts && m.text === other.text
      && m.planId === other.planId && !!m.error === !!other.error
      && JSON.stringify(m.plan ?? null) === JSON.stringify(other.plan ?? null)
      && !!(m.hadImages || m.images?.length) === !!(other.hadImages || other.images?.length)
      && (!m.images?.length || !other.images?.length || sameList(m.images, other.images, (a, b) => a === b))
      && sameList(m.docs, other.docs, (a, b) => a.name === b.name && a.text === b.text)
      && sameList(m.chips, other.chips, (a, b) => a.label === b.label && a.ok === b.ok && a.detail === b.detail));
  });
}

/** Patch a live chat without recreating a deleted chat or overwriting a newer transcript. */
export function updateChatTranscript(
  store: AiStore, chatId: string, expected: readonly AiMsg[], change: (messages: AiMsg[]) => AiMsg[],
): AiStore | null {
  const current = store.chats.find((c) => c.id === chatId);
  if (!current || !sameTranscript(current.messages, expected)) return null;
  const updated = { ...current, messages: change(current.messages).slice(-MAX_MSGS), updatedAt: Math.max(Date.now(), current.updatedAt + 1) };
  return { ...store, chats: sortChats(store.chats.map((c) => c === current ? updated : c)) };
}

/** The same outgoing prefix applies to model routing, edits and retries. */
export function historyBeforeDraft(messages: readonly AiMsg[], editId: string | null): readonly AiMsg[] {
  const index = editId ? messages.findIndex((m) => m.id === editId) : -1;
  return index < 0 ? messages : messages.slice(0, index);
}

export const INTERRUPTED_REPLY_MARKER = '\n\n[Reply interrupted] ';

export function formatErrorReply(cause: string, partial = ''): string {
  const cleanCause = cause.trim() || 'Groq could not complete the reply.';
  const cleanPartial = partial.trim();
  return cleanPartial ? `${cleanPartial}${INTERRUPTED_REPLY_MARKER}${cleanCause}` : cleanCause;
}

export function splitErrorReply(text: string): { partial: string; cause: string } {
  const idx = text.lastIndexOf(INTERRUPTED_REPLY_MARKER);
  if (idx < 0) return { partial: '', cause: text.trim() };
  return { partial: text.slice(0, idx).trim(), cause: text.slice(idx + INTERRUPTED_REPLY_MARKER.length).trim() };
}

export function isGroqAuthErrorText(text: string): boolean {
  return /Settings → Groq AI|Groq key rejected|Groq key or access rejected|No Groq key yet/i.test(text);
}

export interface RetrySource {
  history: AiMsg[];
  replaceId?: string;
  readOnly?: boolean;
  keepChips?: AiToolChip[];
  replacingError?: boolean;
}

export function retrySource(messages: AiMsg[]): RetrySource | null {
  const last = messages[messages.length - 1];
  if (!last || last.planId || last.plan) return null;
  if (last.role === 'assistant' && last.error && last.chips?.length) {
    const history = messages.slice(0, -1);
    return history[history.length - 1]?.role === 'user'
      ? { history, replaceId: last.id, readOnly: true, keepChips: [...last.chips], replacingError: true }
      : null;
  }
  if (last.chips?.length) return null;
  const history = last.role === 'assistant' ? messages.slice(0, -1) : messages;
  return history[history.length - 1]?.role === 'user'
    ? {
        history,
        replaceId: last.role === 'assistant' ? last.id : undefined,
        replacingError: Boolean(last.role === 'assistant' && last.error),
      }
    : null;
}

const BROWSER_CHIP = /hosted browser|Inspected browser|Opened page|Clicked|Typed|Scrolled|Pressed|Chose|Went back|Waited|Needs your action/i;

/** True when one of the recent replies recorded a browser action, so a short follow-up refers to it. */
export function hasRecentBrowserContext(messages: readonly AiMsg[]): boolean {
  return messages.slice(-8).some((m) => m.chips?.some((c) => BROWSER_CHIP.test(c.label)));
}

const BROWSER_FOLLOW_UP = /^(?:and\s+|now\s+|please\s+|ok(?:ay)?,?\s+)*(?:scroll|press|hit|click|tap|go\s+back|back|wait|select|choose|type|try\s+again|continue|retry|yes|yep|do\s+it|open|search)\b/i;

/**
 * A short command such as "scroll down" or "yes, do it" continues the browser task when the
 * hosted browser is open on a trusted site, AI control is on, and recent replies used the browser.
 */
export function isBrowserFollowUpIntent(text: string, state: {
  browserOpen: boolean; siteTrusted: boolean; controlEnabled: boolean; recentBrowserContext: boolean;
}): boolean {
  const trimmed = text.trim();
  return state.browserOpen && state.siteTrusted && state.controlEnabled && state.recentBrowserContext
    && trimmed.length > 0 && trimmed.length <= 160 && BROWSER_FOLLOW_UP.test(trimmed);
}

/** Images a chat context may carry: the limit of the image model, shared with the request guard. */
export const MAX_CHAT_IMAGES = imageLimitFor(GROQ_VISION_MODEL_ID);
const MAX_IMAGE_URL_CHARS = 4_000_000;
const MAX_CONTEXT_MESSAGES = 24;
const MAX_HISTORY_TEXT = 32_000;
const MAX_DOCUMENT_CONTEXT = 32_000;
const MAX_DOC_NAME = 180;

export function isGroqImage(url: string): boolean {
  return url.length <= MAX_IMAGE_URL_CHARS && /^data:image\/(?:jpeg|png|webp);base64,[\da-z+/]+=*$/i.test(url);
}

function contextClip(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = text.charCodeAt(max - 1);
  return text.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 1 : max);
}

/** Latest user text is intact. Draw older context and attachments from independent bounded budgets. */
export function buildChatContext(history: readonly AiMsg[]): ChatMsg[] {
  const usable: AiMsg[] = [];
  for (const m of history) {
    if (m.role === 'assistant' && m.error) {
      if (m.chips?.length) {
        const summary = m.chips.map((c) => `${c.label} (${c.ok ? 'done' : 'not completed'})`).join('; ');
        usable.push({ ...m, text: `Recorded app actions: ${summary}.` });
      }
      continue;
    }
    if (m.role === 'assistant' && m.chips?.length) {
      // Keep what already ran, so "continue" after a stopped or half-finished task knows where it left off.
      const steps = m.chips.slice(-8).map((c) => `${c.label} (${c.ok ? 'done' : 'not completed'})${c.detail ? `: ${c.detail.slice(0, 160)}` : ''}`).join('; ');
      usable.push({ ...m, text: `${m.text}\n[Steps recorded in this reply: ${steps}]` });
      continue;
    }
    usable.push(m);
  }
  const recent = usable.slice(-MAX_CONTEXT_MESSAGES);
  let latestUser = recent.length - 1;
  while (latestUser >= 0 && recent[latestUser].role !== 'user') latestUser--;
  let imageSlots = MAX_CHAT_IMAGES;
  let docChars = MAX_DOCUMENT_CONTEXT;
  let historyChars = MAX_HISTORY_TEXT;
  const context = recent.map((_unused, i) => {
    const index = recent.length - 1 - i;
    const m = recent[index];
    const notes: string[] = [];
    const selected: string[] = [];
    const attached = m.images ?? [];
    let unavailable = 0;
    let omitted = 0;
    for (let j = attached.length - 1; j >= 0; j--) {
      const url = attached[j];
      if (!isGroqImage(url)) unavailable++;
      else if (imageSlots > 0) { imageSlots--; selected.unshift(url); }
      else omitted++;
    }
    if (unavailable || (m.hadImages && !attached.length)) notes.push('[An attached image is no longer available. Ask me to reattach it if needed.]');
    if (omitted) notes.push('[Older attached image(s) omitted to stay within the image limit. Ask me to reattach them if needed.]');

    let skippedDocs = 0;
    for (const doc of m.docs ?? []) {
      const label = contextClip(doc.name.replace(/[\r\n]+/g, ' '), MAX_DOC_NAME);
      const header = `---\nAttached file: ${label}\n`;
      const isJson = /\.json$/i.test(doc.name);
      const sourceWasTruncated = /\n\n…\[truncated at \d+ characters\]$/.test(doc.text);
      if (isJson && (sourceWasTruncated || header.length + doc.text.length > docChars)) {
        skippedDocs++;
      } else if (header.length + doc.text.length <= docChars) {
        notes.push(header + doc.text);
        docChars -= header.length + doc.text.length;
      } else if (docChars > header.length + 120) {
        const marker = '\n[Attachment text shortened.]';
        const clipped = `${header}${contextClip(doc.text, docChars - header.length - marker.length)}${marker}`;
        notes.push(clipped);
        docChars -= clipped.length;
      } else skippedDocs++;
    }
    if (skippedDocs) notes.push(`[${skippedDocs} document attachment(s) omitted to stay within the context limit.]`);

    let text = m.text;
    if (index !== latestUser && text.length) {
      const clipped = contextClip(text, historyChars);
      historyChars -= clipped.length;
      if (clipped !== text) text = `${clipped}${clipped ? '\n' : ''}[Earlier message text shortened.]`;
    }
    if (index === 0 && usable.length > recent.length) notes.unshift('[Earlier conversation turns were omitted.]');
    if (selected.length && !text) text = 'Please analyse the attached image(s).';
    const content = [text, ...notes].filter(Boolean).join('\n\n');
    if (!selected.length) return { role: m.role, content };
    const parts: ContentPart[] = [{ type: 'text', text: content }];
    for (const url of selected) parts.push({ type: 'image_url', image_url: { url } });
    return { role: m.role, content: parts };
  });
  return context.reverse().filter((m) => m.content.length > 0);
}

/** Text-only classifier: recent dialogue for references, no documents or images, valid JSON envelope. */
export function classifierInput(history: readonly AiMsg[]): string {
  const latest = history[history.length - 1]?.text ?? '';
  return JSON.stringify({
    recent: history.slice(-7, -1).map((m) => ({ role: m.role, text: contextClip(m.text, 420) })),
    latest: latest.length <= 2400 ? latest : `${contextClip(latest, 1200)}\n[Text omitted]\n${latest.slice(-1200)}`,
  });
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
