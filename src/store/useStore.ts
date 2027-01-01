import { create } from 'zustand';
import type { Table } from 'dexie';
import { DAYS, activeDayNumber, currentDayNumber, dayByN } from '../data/days';
import {
  db, enqueue, newId,
  type EvidenceRow, type GuideRow, type MoneyRow, type RitualRow, type TouchRow,
} from '../lib/db';
import { feePctFor, netOf } from '../lib/fees';
import { attachTaskIds, splitGuide } from '../lib/guideSplit';
import { composeRaw, upsertTaskSection } from '../lib/guideEdit';
import { arrangeGuide, groqReady } from '../lib/groq';
import { tasksForScenario } from '../lib/compute';
import { isIsoCalendarDate, moneyDateError } from '../lib/recordDates';
import GUIDE_DAY1_RAW from '../data/guideDay1.md?raw';
import { ROOT_NAME, SHOPIFY_REFERRAL_LINK } from '../data/planConstants';

export interface Settings {
  clearance: boolean;
  clearanceDate: string | null;
  scenario: 'A' | 'B' | 'C';
  muted: boolean;
  folderMap: Record<string, string>;
  rootName: string;
  /** Device-local "treat this plan day as today" (1–84). null = real date. Never synced. */
  dayOverride: number | null;
  /** Device-local Shopify Partner referral link (placeholder until pasted). Never synced. */
  referralLink: string;
}

export interface ToastAction { label: string; run: () => void }
export interface Toast { id: number; text: string; undo?: () => void; action?: ToastAction }

interface State {
  hydrated: boolean;
  settings: Settings;
  completion: Record<string, { done: boolean; doneAt: number | null }>;
  touches: TouchRow[];
  money: MoneyRow[];
  rituals: RitualRow[];
  evidence: EvidenceRow[];
  selectedDay: number;
  toasts: Toast[];
  authEmail: string | null;
  sbNonce: number;
  guides: Record<number, GuideRow>;
  pendingImages: string[]; // data-URLs dropped/attached, waiting for the AI page
  pendingDocs: { name: string; text: string }[]; // extracted files waiting for the AI page

  hydrate: () => Promise<void>;
  addPendingImages: (urls: string[]) => void;
  clearPendingImages: () => void;
  addPendingDocs: (docs: { name: string; text: string }[]) => void;
  clearPendingDocs: () => void;
  setAuth: (email: string | null) => void;
  bumpSb: () => void;
  saveGuide: (dayN: number, raw: string) => Promise<number>;
  saveTaskGuide: (dayN: number, taskId: string, body: string) => Promise<void>;
  /** Permanently removes a whole day guide, or one task section. Verified in storage before it returns. */
  deleteGuide: (dayN: number, taskId?: string) => Promise<void>;
  selectDay: (n: number) => void;
  patchSettings: (patch: Partial<Settings>) => Promise<void>;
  toggleTask: (taskId: string, done: boolean) => Promise<void>;

  addTouch: (t: Omit<TouchRow, 'updatedAt'>) => Promise<void>;
  updateTouch: (id: string, patch: Partial<TouchRow>) => Promise<void>;
  deleteTouch: (id: string) => Promise<void>;

  addMoney: (m: Omit<MoneyRow, 'updatedAt' | 'net' | 'feePct'> & { feePct?: number }) => Promise<void>;
  updateMoney: (id: string, patch: Partial<MoneyRow>) => Promise<void>;
  deleteMoney: (id: string) => Promise<void>;

  /** An explicit expected revision (or null for a new week) prevents stale edits. */
  saveRitual: (r: RitualRow, expectedUpdatedAt?: number | null) => Promise<boolean>;
  removeEvidence: (id: string) => Promise<void>;

  toast: (text: string, undo?: () => void, action?: ToastAction) => void;
  dismissToast: (id: number) => void;
}

const DEFAULT_SETTINGS: Settings = {
  clearance: false,
  clearanceDate: null,
  scenario: 'B',
  muted: false,
  folderMap: {},
  rootName: 'sprint',
  dayOverride: null,
  referralLink: SHOPIFY_REFERRAL_LINK,
};

let toastSeq = 1;

async function saveRow<T, K extends string | number>(table: Table<T, K>, name: string, id: K, row: T): Promise<void> {
  await db.transaction('rw', table, db.outbox, async () => {
    await table.put(row);
    await enqueue(name, 'upsert', String(id), row);
  });
}

async function removeRow<T>(table: Table<T, string>, name: string, id: string): Promise<void> {
  await db.transaction('rw', table, db.outbox, async () => {
    await table.delete(id);
    await enqueue(name, 'delete', id, { id });
  });
}

async function persistSettings(s: Settings, previous: Settings): Promise<void> {
  await db.transaction('rw', db.kv, db.outbox, async () => {
    await db.kv.put({ key: 'settings', value: s });
    if (s.clearance !== previous.clearance || s.clearanceDate !== previous.clearanceDate ||
      s.scenario !== previous.scenario || s.muted !== previous.muted) {
      const updatedAt = Date.now();
      await db.kv.put({ key: 'syncSettingsAt', value: updatedAt });
      await enqueue('settings', 'upsert', 'me', { ...s, updatedAt });
    }
  });
}

export const useStore = create<State>((set, get) => ({
  hydrated: false,
  settings: DEFAULT_SETTINGS,
  completion: {},
  touches: [],
  money: [],
  rituals: [],
  evidence: [],
  selectedDay: currentDayNumber(),
  toasts: [],
  authEmail: null,
  sbNonce: 0,
  guides: {},
  pendingImages: [],
  pendingDocs: [],

  addPendingImages: (urls) => set((s) => ({ pendingImages: [...s.pendingImages, ...urls].slice(0, 3) })),
  clearPendingImages: () => set({ pendingImages: [] }),
  addPendingDocs: (docs) => set((s) => ({ pendingDocs: [...s.pendingDocs, ...docs].slice(0, 4) })),
  clearPendingDocs: () => set({ pendingDocs: [] }),

  setAuth: (email) => set({ authEmail: email }),
  bumpSb: () => set((s) => ({ sbNonce: s.sbNonce + 1 })),

  saveGuide: async (dayN, raw) => {
    const tasks = tasksForScenario(dayByN(dayN), get().settings.scenario);
    const titles = tasks.map((t) => t.title);
    const ids = tasks.map((t) => t.id);
    let { title, sections } = splitGuide(raw, titles);
    // messy text + a Groq key → let the model arrange it, then re-split for ids
    if (sections.length < 2 && groqReady()) {
      const ai = await arrangeGuide(raw, titles);
      if (ai) {
        const rebuilt = `## ${ai.title}\n\n${ai.sections.map((s) => `### ${s.title}\n\n${s.body}`).join('\n\n')}`;
        const re = splitGuide(rebuilt, titles);
        title = re.title;
        sections = re.sections;
      }
    }
    sections = attachTaskIds(sections, ids);
    const row: GuideRow = { dayN, title, raw, sections, updatedAt: Date.now() };
    await saveRow(db.guides, 'guides', dayN, row);
    set((s) => ({ guides: { ...s.guides, [dayN]: row } }));
    return sections.length;
  },

  saveTaskGuide: async (dayN, taskId, body) => {
    const tasks = tasksForScenario(dayByN(dayN), get().settings.scenario);
    const index = tasks.findIndex((t) => t.id === taskId);
    if (index < 0) throw new Error(`Task ${taskId} is not on day ${dayN}`);
    const old = get().guides[dayN];
    const title = old?.title ?? `DAY ${dayN}`;
    const sections = upsertTaskSection(old?.sections ?? [], taskId, `TASK ${index + 1} · ${tasks[index].title}`, body);
    const row: GuideRow = { dayN, title, raw: composeRaw(title, sections), sections, updatedAt: Date.now() };
    await saveRow(db.guides, 'guides', dayN, row);
    set((s) => ({ guides: { ...s.guides, [dayN]: row } }));
  },

  deleteGuide: async (dayN, taskId) => {
    const old = get().guides[dayN];
    if (!old) throw new Error(`Day ${dayN} has no saved guide`);
    if (taskId === undefined) {
      // Day 1's starter guide is re-seeded on start-up when missing, so it cannot be removed whole.
      if (dayN === 1) throw new Error('Day 1 keeps its starter guide; delete its task sections instead');
      // Also drop queued guide uploads, so a pending save cannot bring the deleted guide back.
      await db.transaction('rw', db.guides, db.outbox, async () => {
        await db.guides.delete(dayN);
        await db.outbox.filter((item) => item.tbl === 'guides' && item.rowId === String(dayN)).delete();
      });
    } else {
      if (!old.sections.some((s) => s.taskId === taskId)) throw new Error(`Task ${taskId} has no saved guide on Day ${dayN}`);
      const sections = old.sections.filter((s) => s.taskId !== taskId);
      await saveRow(db.guides, 'guides', dayN, { ...old, sections, raw: composeRaw(old.title, sections), updatedAt: Date.now() });
    }
    // Verify in storage, not just in memory: the guide (or the task section) must be gone.
    const stored = await db.guides.get(dayN);
    const removed = taskId === undefined ? !stored : Boolean(stored && !stored.sections.some((s) => s.taskId === taskId));
    if (!removed) throw new Error('The guide is still in storage after the delete');
    set((s) => {
      const guides = { ...s.guides };
      if (stored) guides[dayN] = stored;
      else delete guides[dayN];
      return { guides };
    });
  },

  hydrate: async () => {
    const kvSettings = await db.kv.get('settings');
    const stored = kvSettings ? { ...DEFAULT_SETTINGS, ...(kvSettings.value as Settings) } : DEFAULT_SETTINGS;
    // Folder names are locked to the guide paths, whatever an older build saved.
    const settings: Settings = { ...stored, folderMap: {}, rootName: ROOT_NAME };
    const completionRows = await db.taskCompletion.toArray();
    const completion: State['completion'] = {};
    for (const r of completionRows) completion[r.taskId] = { done: r.done, doneAt: r.doneAt };

    // Historical milestones (e.g. Fiverr ID verification, Day 2) start ticked, once.
    // Local only: not queued for cloud sync, and never overwrites a row the user already has.
    const seedRows = DAYS.flatMap((d) => d.tasks)
      .filter((t) => t.seedDone && !completion[t.id])
      .map((t) => ({ taskId: t.id, done: true, doneAt: null, updatedAt: 0 }));
    if (seedRows.length) {
      await db.taskCompletion.bulkPut(seedRows);
      for (const r of seedRows) completion[r.taskId] = { done: true, doneAt: null };
    }

    // guides: load, then seed the Day 1 walkthrough on first run
    let guideRows = await db.guides.toArray();
    if (!guideRows.some((g) => g.dayN === 1)) {
      const tasks1 = tasksForScenario(dayByN(1), settings.scenario);
      const split = splitGuide(GUIDE_DAY1_RAW, tasks1.map((t) => t.title));
      const row: GuideRow = {
        dayN: 1,
        title: split.title,
        raw: GUIDE_DAY1_RAW,
        sections: attachTaskIds(split.sections, tasks1.map((t) => t.id)),
        updatedAt: 0, // bundled starter must never overwrite a guide edited on another device
      };
      const starter = await db.transaction('rw', db.guides, db.outbox, async () => {
        const latest = await db.guides.get(1);
        if (latest) return latest;
        await db.guides.put(row);
        await enqueue('guides', 'upsert', '1', row);
        return row;
      });
      guideRows = [...guideRows, starter];
    }
    const guides: Record<number, GuideRow> = {};
    for (const g of guideRows) guides[g.dayN] = g;

    set({
      settings,
      completion,
      // Sync runs call hydrate() too. Only the first load opens today (or the override day);
      // later runs keep the day the user has open.
      selectedDay: get().hydrated ? get().selectedDay : activeDayNumber(settings.dayOverride),
      touches: (await db.touches.toArray()).sort((a, b) => b.date.localeCompare(a.date)),
      money: (await db.money.toArray()).sort((a, b) => b.updatedAt - a.updatedAt),
      rituals: await db.rituals.toArray(),
      evidence: (await db.evidence.toArray()).sort((a, b) => b.createdAt - a.createdAt),
      guides,
      hydrated: true,
    });
  },

  selectDay: (n) => set({ selectedDay: Math.min(84, Math.max(1, n)) }),

  patchSettings: async (patch) => {
    const previous = get().settings;
    const settings = { ...previous, ...patch };
    if (patch.dayOverride !== undefined) {
      // Moving "today" also moves the open day; the plan dates stay untouched.
      set({ settings, selectedDay: activeDayNumber(settings.dayOverride) });
    } else {
      set({ settings });
    }
    await persistSettings(settings, previous);
  },

  toggleTask: async (taskId, done) => {
    const now = Date.now();
    const row = { taskId, done, doneAt: done ? now : null, updatedAt: now };
    await saveRow(db.taskCompletion, 'taskCompletion', taskId, row);
    set((s) => ({ completion: { ...s.completion, [taskId]: { done: row.done, doneAt: row.doneAt } } }));
  },

  addTouch: async (t) => {
    if (!isIsoCalendarDate(t.date)) throw new Error('Choose a valid outreach date.');
    const row: TouchRow = { ...t, updatedAt: Date.now() };
    await saveRow(db.touches, 'touches', row.id, row);
    set((s) => ({ touches: [row, ...s.touches] }));
  },

  updateTouch: async (id, patch) => {
    const row = await db.transaction('rw', db.touches, db.outbox, async () => {
      const current = await db.touches.get(id);
      if (!current) throw new Error('This outreach entry is no longer available.');
      const merged = { ...current, ...patch, id, updatedAt: Math.max(Date.now(), current.updatedAt + 1) };
      if (!isIsoCalendarDate(merged.date)) throw new Error('Choose a valid outreach date.');
      await db.touches.put(merged);
      await enqueue('touches', 'upsert', id, merged);
      return merged;
    });
    set((s) => ({ touches: s.touches.map((x) => (x.id === id ? row : x)) }));
  },

  deleteTouch: async (id) => {
    await removeRow(db.touches, 'touches', id);
    set((s) => ({ touches: s.touches.filter((x) => x.id !== id) }));
  },

  addMoney: async (m) => {
    const dateError = moneyDateError(m);
    if (dateError) throw new Error(dateError);
    const feePct = m.feePct ?? feePctFor(m.platform);
    const row: MoneyRow = { ...m, feePct, net: netOf(m.gross, feePct), updatedAt: Date.now() };
    await saveRow(db.money, 'money', row.id, row);
    set((s) => ({ money: [row, ...s.money] }));
  },

  updateMoney: async (id, patch) => {
    const row = await db.transaction('rw', db.money, db.outbox, async () => {
      const current = await db.money.get(id);
      if (!current) throw new Error('This money entry is no longer available.');
      const merged = { ...current, ...patch, id };
      const dateError = moneyDateError(merged);
      if (dateError) throw new Error(dateError);
      const feePct = patch.feePct ?? (patch.platform ? feePctFor(patch.platform) : current.feePct);
      const row: MoneyRow = {
        ...merged, feePct, net: netOf(merged.gross, feePct), updatedAt: Math.max(Date.now(), current.updatedAt + 1),
      };
      await db.money.put(row);
      await enqueue('money', 'upsert', id, row);
      return row;
    });
    set((s) => ({ money: s.money.map((x) => (x.id === id ? row : x)) }));
  },

  deleteMoney: async (id) => {
    await removeRow(db.money, 'money', id);
    set((s) => ({ money: s.money.filter((x) => x.id !== id) }));
  },

  saveRitual: async (r, expectedUpdatedAt) => {
    const row = await db.transaction('rw', db.rituals, db.outbox, async () => {
      const current = await db.rituals.get(r.week);
      if (expectedUpdatedAt !== undefined && (current?.updatedAt ?? null) !== expectedUpdatedAt) return null;
      const updated = { ...r, updatedAt: Math.max(Date.now(), (current?.updatedAt ?? 0) + 1) };
      await db.rituals.put(updated);
      await enqueue('rituals', 'upsert', String(updated.week), updated);
      return updated;
    });
    if (!row) return false;
    set((s) => ({ rituals: [...s.rituals.filter((x) => x.week !== row.week), row] }));
    return true;
  },

  removeEvidence: async (id) => {
    await db.transaction('rw', db.evidence, db.blobs, db.outbox, async () => {
      await db.evidence.delete(id);
      await db.blobs.delete(id);
      await enqueue('evidence', 'delete', id, { id });
    });
    set((s) => ({ evidence: s.evidence.filter((x) => x.id !== id) }));
  },

  toast: (text, undo, action) => {
    const id = toastSeq++;
    set((s) => ({ toasts: [...s.toasts, { id, text, undo, action }] }));
    setTimeout(() => get().dismissToast(id), undo || action ? 9000 : 3500);
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export { newId };
