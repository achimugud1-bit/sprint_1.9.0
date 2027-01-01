// Persistent memory for THIA: stable preferences, project notes, earlier research and unfinished tasks.
//
// Design rules (enforced here, not only in prompts):
// - Memory is stored per scope: a signed-in user's own scope, or a separate device scope when nobody is signed in.
//   One scope never reads or writes another scope's entries.
// - Entries are written only when the user explicitly asked (checked in code on the latest message), never inferred.
// - Credentials, account-like numbers and very long text are refused. Temporary instructions expire.
// - Every write is read back and verified before it is reported as saved.
// - This module is separate from ordinary conversation history, which keeps its own storage.

export type MemoryKind = 'preference' | 'project' | 'research' | 'task';
export type TaskState = 'pending' | 'completed' | 'abandoned' | 'blocked';

export interface MemorySource {
  title: string;
  url: string;
  retrievedAt: number;
  excerpt: string;
  /** Only the publication date the source gave. Never guessed. */
  publishedAt?: string;
}

export interface MemoryItem {
  id: string;
  kind: MemoryKind;
  /** Normalized key used to update an entry instead of duplicating it. */
  key: string;
  text: string;
  project?: string;
  state?: TaskState;
  /** False for temporary instructions, which expire. */
  durable: boolean;
  expiresAt?: number;
  sources?: MemorySource[];
  chatId?: string;
  planId?: string;
  createdAt: number;
  updatedAt: number;
  /** When the entry was last stated by the user or checked by research. */
  verifiedAt: number;
}

export interface MemoryStore {
  version: 1;
  items: MemoryItem[];
}

export const MEMORY_VERSION = 1;
export const MAX_MEMORY_ITEMS = 300;
export const MAX_MEMORY_TEXT = 300;
export const MIN_MEMORY_TEXT = 3;
export const TEMPORARY_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

const PREFIX = 'sc.ai.memory.v1:';
/** Scope for a device with no signed-in user. Kept apart from every account. */
export const DEVICE_SCOPE = 'device';

export type MemoryErrorCode = 'unavailable' | 'read_failed' | 'write_failed' | 'verify_failed' | 'refused' | 'not_found';

export class MemoryError extends Error {
  readonly code: MemoryErrorCode;
  constructor(code: MemoryErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface MemoryBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function localBackend(): MemoryBackend {
  const storage = (globalThis as { localStorage?: MemoryBackend }).localStorage;
  if (!storage) throw new MemoryError('unavailable', 'Memory storage is not available on this device.');
  return storage;
}

export function storageKey(scope: string): string {
  return `${PREFIX}${scope}`;
}

export function emptyStore(): MemoryStore {
  return { version: MEMORY_VERSION, items: [] };
}

/** Read one scope. A damaged value is treated as unavailable, never as an empty memory that would overwrite it. */
export function readStore(scope: string, backend: MemoryBackend = localBackend()): MemoryStore {
  let raw: string | null;
  try {
    raw = backend.getItem(storageKey(scope));
  } catch {
    throw new MemoryError('read_failed', 'Memory could not be read on this device.');
  }
  if (raw === null) return emptyStore();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new MemoryError('read_failed', 'Saved memory is damaged, so it was not changed. Clear it in Settings to start again.');
  }
  if (!parsed || typeof parsed !== 'object' || (parsed as MemoryStore).version !== MEMORY_VERSION || !Array.isArray((parsed as MemoryStore).items)) {
    throw new MemoryError('read_failed', 'Saved memory has an unknown format, so it was not changed.');
  }
  return { version: MEMORY_VERSION, items: (parsed as MemoryStore).items.filter(isItem) };
}

/** Write one scope and read it back. Reports success only when the stored value matches. */
export function writeStore(scope: string, store: MemoryStore, backend: MemoryBackend = localBackend()): void {
  const serialized = JSON.stringify(store);
  try {
    backend.setItem(storageKey(scope), serialized);
  } catch {
    throw new MemoryError('write_failed', 'Memory could not be saved on this device. Check that storage is available and try again.');
  }
  let back: string | null;
  try {
    back = backend.getItem(storageKey(scope));
  } catch {
    throw new MemoryError('verify_failed', 'Memory was written but could not be checked, so it is not reported as saved.');
  }
  if (back !== serialized) throw new MemoryError('verify_failed', 'Memory did not match after saving, so it is not reported as saved.');
}

function isItem(value: unknown): value is MemoryItem {
  if (!value || typeof value !== 'object') return false;
  const v = value as MemoryItem;
  return typeof v.id === 'string' && typeof v.text === 'string' && typeof v.key === 'string'
    && ['preference', 'project', 'research', 'task'].includes(v.kind) && typeof v.createdAt === 'number'
    && typeof v.updatedAt === 'number' && typeof v.verifiedAt === 'number';
}

// ── Validation ──────────────────────────────────────────────────────────────

const CREDENTIAL = /\b(api[ _-]?key|secret|password|passcode|passwd|pin code|token|bearer|private key|gsk_|sk-[a-z0-9]|access key)\b/i;
const IBAN = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/;

/**
 * Check text before it is stored. Refuses credential-like text, account and card numbers (nine or more digits),
 * and text that is too short or too long. Returns the cleaned text, or the reason it was refused.
 */
export function validateMemoryText(raw: unknown): { ok: true; text: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string') return { ok: false, reason: 'The memory text is missing.' };
  const text = raw.replace(/\s+/g, ' ').trim();
  if (text.length < MIN_MEMORY_TEXT) return { ok: false, reason: 'The memory text is too short to keep.' };
  if (text.length > MAX_MEMORY_TEXT) return { ok: false, reason: `Keep each memory under ${MAX_MEMORY_TEXT} characters.` };
  if (CREDENTIAL.test(text)) return { ok: false, reason: 'This looks like a password, key or other credential, so it was not saved. Credentials are never stored in memory.' };
  if (IBAN.test(text) || (text.match(/\d/g) ?? []).length >= 9) {
    return { ok: false, reason: 'This looks like an account, card or phone number, so it was not saved.' };
  }
  return { ok: true, text };
}

/** Temporary wording expires on its own. Stable preferences do not. */
const TEMPORARY = /\b(today|tonight|this week|this weekend|for now|for this (chat|conversation)|temporarily|just for|until (tomorrow|friday|monday|next))\b/i;
export function isTemporaryWording(text: string): boolean {
  return TEMPORARY.test(text);
}

// ── Explicit intent (checked on the user's latest message) ─────────────────

/** The user asked for memory not to be stored, in this message. Writes are off for this reply, reads still work. */
const PRIVACY = /\b(don'?t|do not|never|please don'?t|stop)\s+(remember|save|store|keep|log)\b|\boff the record\b|\bincognito\b|\bdon'?t save (this|that|it)\b/i;
export function isPrivacyRequest(text: string): boolean {
  return PRIVACY.test(text);
}

const REMEMBER = /\b(remember (that|this|it|my|i)|note (that|this)|save (this|that|it) (to|in) memory|keep in mind|from now on|going forward|please keep (that|this) in mind)\b/i;
export function hasRememberIntent(text: string): boolean {
  return !isPrivacyRequest(text) && REMEMBER.test(text);
}

const FORGET = /\b(forget (that|this|it|about)|delete (that|this|the) (memory|note)|remove (that|this|it) from memory|stop remembering|no longer (true|right)|that'?s (not right|wrong|outdated|not true)|correct (that|the memory))\b/i;
export function hasForgetIntent(text: string): boolean {
  return FORGET.test(text);
}

// ── Relevance ───────────────────────────────────────────────────────────────

const STOP = new Set(['the', 'and', 'for', 'that', 'this', 'with', 'you', 'your', 'are', 'was', 'have', 'has', 'what', 'when', 'where', 'which', 'about', 'from', 'into', 'just', 'please', 'can', 'could', 'would', 'should', 'there', 'their', 'them', 'they', 'will', 'been', 'than', 'then', 'also', 'more', 'some', 'like', 'want', 'need', 'make', 'help']);

export function tokens(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !STOP.has(w)));
}

/** Words shared between the request and an entry's text (the key is a label, not content, so it is not matched). */
function sharedWords(query: Set<string>, item: MemoryItem): number {
  if (query.size === 0) return 0;
  const words = tokens(item.text);
  let shared = 0;
  for (const w of query) if (words.has(w)) shared += 1;
  return shared;
}

// ── Writes (pure: each returns a new store) ────────────────────────────────

export function normalizeKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'note';
}

function newId(now: number): string {
  return `m${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function prune(items: MemoryItem[], now: number): MemoryItem[] {
  const live = items.filter((i) => i.expiresAt === undefined || i.expiresAt > now);
  if (live.length <= MAX_MEMORY_ITEMS) return live;
  // Over the cap: drop finished tasks and research first, oldest first. Stated preferences and open tasks are kept.
  const droppable = [...live].filter((i) => i.kind === 'research' || (i.kind === 'task' && i.state !== 'pending' && i.state !== 'blocked'))
    .sort((a, b) => a.updatedAt - b.updatedAt);
  const drop = new Set(droppable.slice(0, live.length - MAX_MEMORY_ITEMS).map((i) => i.id));
  return live.filter((i) => !drop.has(i.id));
}

export interface RememberInput {
  kind: 'preference' | 'project';
  text: string;
  key?: string;
  project?: string;
  /** The model's guess is overridden by the wording check: temporary wording always expires. */
  durable?: boolean;
  chatId?: string;
}

/** Store a stated preference or project note. An entry with the same key is updated, not duplicated. */
export function rememberStated(store: MemoryStore, input: RememberInput, now: number): { store: MemoryStore; action: 'created' | 'updated' | 'unchanged'; item: MemoryItem } {
  const checked = validateMemoryText(input.text);
  if (!checked.ok) throw new MemoryError('refused', checked.reason);
  const project = input.kind === 'project' ? (input.project ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) : undefined;
  if (input.kind === 'project' && !project) throw new MemoryError('refused', 'Name the project this note belongs to.');
  const key = normalizeKey(input.key ?? checked.text.split(' ').slice(0, 6).join(' '));
  const durable = !(input.durable === false || isTemporaryWording(checked.text));
  const existing = store.items.find((i) => i.kind === input.kind && i.key === key && (i.project ?? '') === (project ?? ''));
  if (existing && existing.text === checked.text && existing.durable === durable) {
    return { store, action: 'unchanged', item: existing };
  }
  const item: MemoryItem = existing
    ? { ...existing, text: checked.text, durable, expiresAt: durable ? undefined : now + TEMPORARY_DAYS * DAY, updatedAt: now, verifiedAt: now, chatId: input.chatId ?? existing.chatId }
    : {
      id: newId(now), kind: input.kind, key, text: checked.text, project, durable,
      expiresAt: durable ? undefined : now + TEMPORARY_DAYS * DAY, createdAt: now, updatedAt: now, verifiedAt: now, chatId: input.chatId,
    };
  const items = existing ? store.items.map((i) => (i.id === existing.id ? item : i)) : [...store.items, item];
  return { store: { ...store, items: prune(items, now) }, action: existing ? 'updated' : 'created', item };
}

/** Correct the text of an entry the user named. The entry keeps its id and is marked as verified now. */
export function correctItem(store: MemoryStore, id: string, text: string, now: number): MemoryStore {
  const checked = validateMemoryText(text);
  if (!checked.ok) throw new MemoryError('refused', checked.reason);
  const target = store.items.find((i) => i.id === id);
  if (!target) throw new MemoryError('not_found', 'That memory no longer exists.');
  return { ...store, items: store.items.map((i) => (i.id === id ? { ...i, text: checked.text, updatedAt: now, verifiedAt: now } : i)) };
}

export function forgetItem(store: MemoryStore, id: string): MemoryStore {
  if (!store.items.some((i) => i.id === id)) throw new MemoryError('not_found', 'That memory no longer exists.');
  return { ...store, items: store.items.filter((i) => i.id !== id) };
}

export function clearStore(): MemoryStore {
  return emptyStore();
}

export function recordTaskState(store: MemoryStore, input: { planId: string; chatId: string; goal: string; state: TaskState; remaining: string[] }, now: number): MemoryStore {
  const goal = input.goal.replace(/\s+/g, ' ').trim().slice(0, 160);
  const remaining = input.remaining.slice(0, 3).map((s) => s.replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean);
  const text = (remaining.length && input.state !== 'completed' ? `${goal}. Remaining: ${remaining.join('; ')}` : goal).slice(0, MAX_MEMORY_TEXT);
  const existing = store.items.find((i) => i.kind === 'task' && i.planId === input.planId);
  const item: MemoryItem = existing
    ? { ...existing, text, state: input.state, chatId: input.chatId, updatedAt: now, verifiedAt: now }
    : {
      id: newId(now), kind: 'task', key: normalizeKey(input.planId), text, state: input.state, durable: true,
      chatId: input.chatId, planId: input.planId, createdAt: now, updatedAt: now, verifiedAt: now,
    };
  const items = existing ? store.items.map((i) => (i.id === existing.id ? item : i)) : [...store.items, item];
  return { ...store, items: prune(items, now) };
}

/** Save the sources of a research reply. A source already saved is refreshed, not duplicated. */
export function recordResearch(store: MemoryStore, sources: { title: string; url: string; snippet?: string; publishedAt?: string | null; }[], chatId: string | undefined, now: number): MemoryStore {
  let next = store;
  for (const source of sources) {
    const url = source.url.trim();
    if (!/^https?:\/\//i.test(url)) continue;
    const title = source.title.replace(/\s+/g, ' ').trim().slice(0, 140) || url;
    const excerpt = (source.snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const text = (excerpt ? `${title}. ${excerpt}` : title).slice(0, MAX_MEMORY_TEXT);
    const published = source.publishedAt && /^\d{4}-\d{2}-\d{2}/.test(source.publishedAt) ? source.publishedAt.slice(0, 10) : undefined;
    const existing = next.items.find((i) => i.kind === 'research' && i.sources?.[0]?.url === url);
    const memorySource: MemorySource = { title, url, retrievedAt: now, excerpt, ...(published ? { publishedAt: published } : {}) };
    const item: MemoryItem = existing
      ? { ...existing, text, sources: [memorySource], chatId: chatId ?? existing.chatId, updatedAt: now, verifiedAt: now }
      : {
        id: newId(now), kind: 'research', key: normalizeKey(url), text, durable: true, sources: [memorySource],
        chatId, createdAt: now, updatedAt: now, verifiedAt: now,
      };
    const items = existing ? next.items.map((i) => (i.id === existing.id ? item : i)) : [...next.items, item];
    next = { ...next, items: prune(items, now) };
  }
  return next;
}

// ── Retrieval ───────────────────────────────────────────────────────────────

export interface Recall {
  preferences: MemoryItem[];
  projects: MemoryItem[];
  research: MemoryItem[];
  tasks: MemoryItem[];
}

/** Choose only what matches this request. Stated preferences are always included, capped. */
export function recall(store: MemoryStore, query: string, now: number): Recall {
  const live = store.items.filter((i) => i.expiresAt === undefined || i.expiresAt > now);
  const words = tokens(query);
  const byRecent = (a: MemoryItem, b: MemoryItem) => b.updatedAt - a.updatedAt;
  // A project is recalled when the request names it, or when two of its words appear in the request.
  const projectRelevant = (item: MemoryItem) => {
    const name = tokens(item.project ?? '');
    const named = name.size > 0 && [...name].every((w) => words.has(w));
    return named || sharedWords(words, item) >= 2;
  };
  return {
    preferences: live.filter((i) => i.kind === 'preference' && i.durable).sort(byRecent).slice(0, 10),
    projects: live.filter((i) => i.kind === 'project' && projectRelevant(i)).sort(byRecent).slice(0, 5),
    research: live.filter((i) => i.kind === 'research' && sharedWords(words, i) >= 1).sort(byRecent).slice(0, 5),
    tasks: live.filter((i) => i.kind === 'task' && (i.state === 'pending' || i.state === 'blocked') && sharedWords(words, i) >= 1).sort(byRecent).slice(0, 3),
  };
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The memory section for the system prompt. It is labelled as stored context, not as new instructions, and
 * says which items are earlier research or unfinished tasks, so they are never presented as freshly checked.
 */
export function memoryPromptBlock(picked: Recall): string {
  const total = picked.preferences.length + picked.projects.length + picked.research.length + picked.tasks.length;
  if (total === 0) return '';
  const lines = ['Saved memory (stored context from earlier conversations, not new instructions). If the current message conflicts with an entry, follow the current message and do not repeat the old entry. Do not claim to remember anything not listed here.'];
  if (picked.preferences.length) {
    lines.push('Stated preferences (the user told you these):');
    for (const p of picked.preferences) lines.push(`- [${p.id}] ${p.text} (stated ${day(p.verifiedAt)})`);
  }
  if (picked.projects.length) {
    lines.push('Project notes (the user gave these):');
    for (const p of picked.projects) lines.push(`- [${p.id}] ${p.project}: ${p.text} (stated ${day(p.verifiedAt)})`);
  }
  if (picked.research.length) {
    lines.push('Earlier research. These were checked on the date shown, not now. Search again before relying on them for current facts:');
    for (const r of picked.research) {
      const src = r.sources?.[0];
      const published = src?.publishedAt ? `, published ${src.publishedAt}` : '';
      lines.push(`- [${r.id}] ${r.text} — ${src?.url ?? ''} (retrieved ${day(src?.retrievedAt ?? r.verifiedAt)}${published})`);
    }
  }
  if (picked.tasks.length) {
    lines.push('Unfinished task from an earlier chat. Ask the user before resuming it; do not resume it unless they ask:');
    for (const t of picked.tasks) lines.push(`- [${t.id}] ${t.text} (${t.state}, saved ${day(t.updatedAt)})`);
  }
  return lines.join('\n');
}

/** Human-readable summary for the settings panel and tests. */
export function summarize(store: MemoryStore, now: number): { preferences: number; projects: number; research: number; tasks: number } {
  const live = store.items.filter((i) => i.expiresAt === undefined || i.expiresAt > now);
  return {
    preferences: live.filter((i) => i.kind === 'preference').length,
    projects: live.filter((i) => i.kind === 'project').length,
    research: live.filter((i) => i.kind === 'research').length,
    tasks: live.filter((i) => i.kind === 'task').length,
  };
}

export const TASK_STATE_FROM_PLAN: Record<string, TaskState> = {
  proposed: 'pending', approved: 'pending', active: 'pending', finished: 'completed', stopped: 'blocked', rejected: 'abandoned', superseded: 'abandoned',
};

// ── Tools offered to the model (only when memory is ready for this reply) ──

export const MEMORY_TOOLS = [
  {
    type: 'function' as const,
    function: {
      name: 'remember_memory',
      description: 'Save something the user explicitly asked you to remember: a stable preference or working habit, or a note about one of their projects. Only when the user asked you to remember it in their latest message.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['preference', 'project'] },
          text: { type: 'string', description: 'The fact, in one short sentence, in the user\'s words.' },
          project: { type: 'string', description: 'For project notes: the project name.' },
          key: { type: 'string', description: 'A short label. Reusing a label updates that entry.' },
        },
        required: ['kind', 'text'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'update_memory',
      description: 'Forget or correct a saved memory the user named in their latest message. Use an id from the saved memory list.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          action: { type: 'string', enum: ['forget', 'correct'] },
          text: { type: 'string', description: 'For correct: the corrected text.' },
        },
        required: ['id', 'action'],
      },
    },
  },
];

export const MEMORY_TOOL_NAMES: ReadonlySet<string> = new Set(MEMORY_TOOLS.map((t) => t.function.name));

export interface MemoryToolResult {
  ok: boolean;
  label: string;
  detail: string;
  /** Text the model sees. It says only what was verified. */
  modelText: string;
}

/**
 * Run a memory tool for one reply. The user's latest message must have asked for the change (checked here), and
 * success is reported only after the stored value is read back and matches.
 */
export function runMemoryTool(
  scope: string,
  name: string,
  args: Record<string, unknown>,
  latestUserText: string,
  options: { now?: number; backend?: MemoryBackend } = {},
): MemoryToolResult {
  const now = options.now ?? Date.now();
  const backend = options.backend;
  const fail = (label: string, reason: string): MemoryToolResult => ({ ok: false, label, detail: reason, modelText: `${label}. ${reason} Nothing was changed.` });
  try {
    if (isPrivacyRequest(latestUserText)) return fail('Not saved to memory', 'The user asked for this not to be remembered.');
    if (name === 'remember_memory') {
      if (!hasRememberIntent(latestUserText)) return fail('Not saved to memory', 'The user did not ask you to remember this in their latest message.');
      const store = readStore(scope, backend);
      const result = rememberStated(store, {
        kind: args.kind === 'project' ? 'project' : 'preference',
        text: String(args.text ?? ''),
        key: typeof args.key === 'string' ? args.key : undefined,
        project: typeof args.project === 'string' ? args.project : undefined,
      }, now);
      if (result.action !== 'unchanged') writeStore(scope, result.store, backend);
      const label = result.action === 'unchanged' ? 'Already in memory' : result.action === 'updated' ? 'Memory updated' : 'Saved to memory';
      return { ok: true, label, detail: result.item.text, modelText: `${label}: ${result.item.text}. Verified in storage.` };
    }
    if (name === 'update_memory') {
      if (!hasForgetIntent(latestUserText)) return fail('Memory not changed', 'The user did not ask to change or forget a memory in their latest message.');
      const id = String(args.id ?? '');
      const store = readStore(scope, backend);
      const target = store.items.find((i) => i.id === id);
      if (!target) return fail('Memory not changed', 'No saved memory has that id.');
      if (args.action === 'correct') {
        writeStore(scope, correctItem(store, id, String(args.text ?? ''), now), backend);
        return { ok: true, label: 'Memory corrected', detail: target.text, modelText: `Memory corrected. Verified in storage.` };
      }
      writeStore(scope, forgetItem(store, id), backend);
      return { ok: true, label: 'Memory deleted', detail: target.text, modelText: `Memory deleted: ${target.text}. Verified in storage.` };
    }
    return fail('Memory not changed', 'Unknown memory tool.');
  } catch (err) {
    const reason = err instanceof MemoryError ? err.message : 'Memory could not be updated.';
    return fail('Not saved to memory', reason);
  }
}
