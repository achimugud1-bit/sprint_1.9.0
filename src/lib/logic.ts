import { addDaysIso, diffDaysIso, FIVERR_CUTOFF_DAY, STUDY_PAUSE_LIFT_ISO } from './dates';
import type { DayData, Task } from './schedule';

export type Scenario = 'A' | 'B' | 'C';
export type Channel = 'email' | 'linkedin' | 'instagram' | 'other';
export type MoneyStatus = 'open' | 'delivered' | 'received';

export interface Touch {
  id: string;
  name: string; // store or contact name
  channel: Channel;
  sentIso: string;
  sent: boolean;
  replied: boolean;
}

export interface FollowUpLogEntry {
  touchId: string;
  offset: 3 | 7;
  iso: string; // date the follow-up was logged
}

export interface MoneyEntry {
  id: string;
  client: string;
  amount: number; // USD as stated by the guide ($)
  status: MoneyStatus;
  deliveredIso?: string;
  receivedIso?: string;
}

export interface EvidenceRecord {
  fileName: string;
  savedAt: string;
  size: number;
}

export interface AppState {
  version: 1;
  completed: Record<string, string>; // task id -> ISO timestamp
  clearance: boolean; // Learn2Earn Clearance Granted
  scenario: Scenario; // Season 2 scenario
  folderPath: string; // evidence folder label (see EvidenceUpload for limits)
  studyPauseLiftedManually: boolean;
  touches: Touch[];
  money: MoneyEntry[];
  firstClientWorkIso: string | null; // starts the Learn2Earn 14-day clock
  l2eDeclaredIso: string | null;
  evidence: Record<string, EvidenceRecord>; // keyed by canonical evidence path
  followUpLog: FollowUpLogEntry[];
}

export const DEFAULT_STATE: AppState = {
  version: 1,
  completed: {},
  clearance: false,
  scenario: 'B',
  folderPath: 'sprint/',
  studyPauseLiftedManually: false,
  touches: [],
  money: [],
  firstClientWorkIso: null,
  l2eDeclaredIso: null,
  evidence: {},
  followUpLog: [],
};

export const GOAL_SUCCESS = 300;
export const GOAL_STRETCH = 500;
export const L2E_WINDOW_DAYS = 14;

/** Parse stored JSON defensively. Anything malformed falls back to defaults. */
export function parseState(raw: string | null): AppState {
  if (!raw) return { ...DEFAULT_STATE };
  try {
    const v = JSON.parse(raw) as Partial<AppState>;
    if (!v || typeof v !== 'object' || v.version !== 1) return { ...DEFAULT_STATE };
    return {
      ...DEFAULT_STATE,
      ...v,
      completed: isRecordOfStrings(v.completed) ? v.completed : {},
      touches: Array.isArray(v.touches) ? v.touches : [],
      money: Array.isArray(v.money) ? v.money : [],
      evidence: isRecordOfObjects(v.evidence) ? v.evidence : {},
      followUpLog: Array.isArray(v.followUpLog) ? v.followUpLog : [],
      scenario: v.scenario === 'A' || v.scenario === 'C' ? v.scenario : 'B',
      clearance: v.clearance === true,
      studyPauseLiftedManually: v.studyPauseLiftedManually === true,
      folderPath: typeof v.folderPath === 'string' ? v.folderPath : DEFAULT_STATE.folderPath,
      firstClientWorkIso: typeof v.firstClientWorkIso === 'string' ? v.firstClientWorkIso : null,
      l2eDeclaredIso: typeof v.l2eDeclaredIso === 'string' ? v.l2eDeclaredIso : null,
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function isRecordOfStrings(x: unknown): x is Record<string, string> {
  return !!x && typeof x === 'object' && !Array.isArray(x) && Object.values(x).every((v) => typeof v === 'string');
}

function isRecordOfObjects(x: unknown): x is Record<string, EvidenceRecord> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}

/** What a task shows right now: LOCKED tasks show their fallback until clearance is granted. */
export function visibleTask(task: Task, clearance: boolean): { title: string; locked: boolean; usingFallback: boolean } {
  if (task.status === 'LOCKED' && !clearance) {
    if (task.fallback) return { title: `Fallback: ${task.fallback}`, locked: true, usingFallback: true };
    return { title: 'Locked until Learn2Earn clearance is granted (no fallback in the guide).', locked: true, usingFallback: true };
  }
  return { title: task.title, locked: task.status === 'LOCKED', usingFallback: false };
}

/** Task completion, plus the Learn2Earn clock: the first real client task starts it. */
export function toggleTask(state: AppState, task: Task, nowIso: string, nowTs: string): AppState {
  const isDone = !!state.completed[task.id];
  const completed = { ...state.completed };
  if (isDone) {
    delete completed[task.id];
    return { ...state, completed };
  }
  completed[task.id] = nowTs;
  const clientWork = task.status === 'LOCKED' && state.clearance;
  return {
    ...state,
    completed,
    firstClientWorkIso: state.firstClientWorkIso ?? (clientWork ? nowIso : null),
  };
}

/** Learn2Earn declaration: due 14 days after the first actual client work. */
export function l2eStatus(state: AppState, todayIso: string): null | { dueIso: string; daysLeft: number; declared: boolean } {
  if (!state.firstClientWorkIso) return null;
  const dueIso = addDaysIso(state.firstClientWorkIso, L2E_WINDOW_DAYS);
  return { dueIso, daysLeft: diffDaysIso(todayIso, dueIso), declared: !!state.l2eDeclaredIso };
}

/** AUTO follow-ups: sent, no reply, and exactly 3 or 7 days since sent. */
export function autoFollowUps(
  touches: Touch[],
  todayIso: string,
  log: FollowUpLogEntry[] = [],
): Array<{ touch: Touch; offset: 3 | 7 }> {
  const out: Array<{ touch: Touch; offset: 3 | 7 }> = [];
  for (const touch of touches) {
    if (!touch.sent || touch.replied) continue;
    const elapsed = diffDaysIso(touch.sentIso, todayIso);
    if (elapsed !== 3 && elapsed !== 7) continue;
    const done = log.some((e) => e.touchId === touch.id && e.offset === elapsed);
    if (!done) out.push({ touch, offset: elapsed });
  }
  return out;
}

/** One-tap action: write the follow-up log entry for a due touch. */
export function logFollowUp(state: AppState, touchId: string, offset: 3 | 7, todayIso: string): AppState {
  if (state.followUpLog.some((e) => e.touchId === touchId && e.offset === offset)) return state;
  return { ...state, followUpLog: [...state.followUpLog, { touchId, offset, iso: todayIso }] };
}

/** AUTO invoice chase: delivered, not yet received, and at least 3 days since delivery. */
export function invoiceChases(money: MoneyEntry[], todayIso: string): Array<{ entry: MoneyEntry; daysSince: number }> {
  return money
    .filter((m) => m.status === 'delivered' && m.deliveredIso)
    .map((m) => ({ entry: m, daysSince: diffDaysIso(m.deliveredIso as string, todayIso) }))
    .filter((x) => x.daysSince >= 3);
}

export function netReceived(money: MoneyEntry[]): number {
  return money.filter((m) => m.status === 'received').reduce((sum, m) => sum + m.amount, 0);
}

export function completedCount(state: AppState): number {
  return Object.keys(state.completed).length;
}

export function pct(value: number, goal: number): number {
  return Math.min(100, Math.round((value / goal) * 100));
}

/** Study pause: lifts on 1 Mar 2027, or earlier once $500 is received, or by manual toggle. */
export function studyPauseStatus(state: AppState, todayIso: string): { lifted: boolean; reason: string } {
  if (state.studyPauseLiftedManually) return { lifted: true, reason: 'Lifted manually in Settings.' };
  if (netReceived(state.money) >= GOAL_STRETCH) return { lifted: true, reason: '$500 received.' };
  if (todayIso >= STUDY_PAUSE_LIFT_ISO) return { lifted: true, reason: 'Reached 1 Mar 2027.' };
  return { lifted: false, reason: 'Paused until 1 Mar 2027 or $500 received.' };
}

/**
 * Hours to show for a day under the chosen Season 2 scenario.
 * Season 1 is unchanged. Scenario A (2.5h) and C (4h) are hardcoded placeholders,
 * because the guide defines only Scenario B (1.5h). Task minutes are not rescaled.
 */
export const SCENARIO_S2_HOURS: Record<Scenario, string | null> = { A: '2.5h', B: null, C: '4h' };

export function hoursForScenario(day: DayData, scenario: Scenario): { label: string; note?: string } {
  const s2 = SCENARIO_S2_HOURS[scenario];
  if (day.season === 1 || s2 === null) return { label: day.hoursLabel };
  if (day.hoursLabel === 'OFF') return { label: day.hoursLabel };
  return {
    label: s2,
    note: `Scenario ${scenario} (placeholder): the guide defines only Scenario B. Task minutes are unchanged.`,
  };
}

export const FIVERR_CUTOFF_NOTE = `Day ${FIVERR_CUTOFF_DAY} (Sun 28 Feb) is the last day to deliver Fiverr jobs.`;

/** Evidence files must carry the exact file name from the guide's path. */
export function validateEvidenceFile(fileName: string, canonicalPath: string): string | null {
  const wantExt = canonicalPath.slice(canonicalPath.lastIndexOf('.')).toLowerCase();
  const gotExt = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.')).toLowerCase() : '';
  if (gotExt !== wantExt) {
    return `This evidence must be ${wantExt} (the guide's path ends in ${wantExt}). Choose a file of that type.`;
  }
  return null;
}

export function canonicalName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Learn2Earn declaration evidence file name, anchored to the declaration date. */
export function l2eEvidencePath(declaredIso: string): string {
  return `sprint/01-admin/${declaredIso}_l2e-written-declaration.pdf`;
}

export function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
