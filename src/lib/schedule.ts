import { RAW_DAYS, type RawDay, type RawRow } from '../data/daysData';
import { isoForDayNumber, SEASON_2_START_DAY } from './dates';

export type Device = 'LAPTOP' | 'EITHER' | 'PHONE';
export type TaskStatus = 'NORMAL' | 'LOCKED';
export type DynamicSlot = 'AUTO_FOLLOWUP' | 'AUTO_INVOICE_CHASE';
export type DerivedField = 'device' | 'duration' | 'category' | 'evidence';

export interface Task {
  id: string;
  day: number;
  order: number; // position in the guide (1-based); display sorting never changes this
  device: Device;
  category: string;
  durationMin: number;
  title: string;
  status: TaskStatus;
  fallback?: string;
  evidencePath?: string;
  evidencePaths?: string[];
  dynamic?: DynamicSlot;
  source: 'guide' | 'added';
  meta: { derived: boolean; derivedFields: DerivedField[] };
}

export interface DayData {
  day: number;
  iso: string;
  dateLabel: string; // e.g. "Mon 21 Dec"
  week: number;
  weekName: string;
  phase: 0 | 1 | 2 | 3;
  phaseName: string;
  season: 1 | 2;
  hoursLabel: string;
  banner: string;
  bannerDerived: true;
  keyDates: string[];
  tasks: Task[];
}

export const WEEK_NAMES: Record<number, string> = {
  1: 'Foundation',
  2: 'Proof',
  3: 'Push',
  4: 'Convert',
  5: 'Raise Prices',
  6: 'Close $150+ Jobs',
  7: 'Season 2 Transition',
  8: 'Deliver & Checkpoint',
  9: 'Land $150+ Jobs',
  10: 'Fiverr Delivery Cutoff',
  11: 'Wrap Up & Study Check',
  12: 'Final Tally & Retrospective',
};

export const PHASE_NAMES: Record<0 | 1 | 2 | 3, string> = {
  0: 'Phase 0 · Foundation',
  1: 'Phase 1 · Proof',
  2: 'Phase 2 · Raise / Transition',
  3: 'Phase 3 · Final Push',
};

// Key dates and deadlines stated in the guide (plus the Day 56 and Day 71 overrides).
const KEY_DATES: Record<number, string[]> = {
  1: ['Sprint starts Mon 21 Dec 2026.'],
  7: ['Phase 0 gate (Sun 27 Dec).'],
  14: ['Week 2 checkpoint (Sun 3 Jan).'],
  21: ['Week 3 checkpoint (Sun 10 Jan).'],
  22: ['SIGNING DEADLINE: Learn2Earn signing (Mon 11 Jan).'],
  28: ['Week 4 checkpoint (Sun 17 Jan).'],
  42: [
    'Week 6 checkpoint (Sun 31 Jan). Season 1 ends today.',
    'If both NO: "Pivot: 100% direct outreach plus free testimonial work for two more weeks; pause Upwork spend."',
  ],
  43: ['Season 2 starts (Mon 1 Feb). Learn2Earn resumes; stipend ends 1 Feb 2027.'],
  56: [
    'Week 8 checkpoint (Sun 14 Feb).',
    'If $150+ is not received: "Below $150 received means reset the goal honestly to $300 by the end of the sprint (Week 12), or change the offer entirely. No shame, just data."',
  ],
  70: [
    'Fiverr cutoff: all Fiverr jobs must be delivered by Sun 28 Feb (Day 70). Fiverr holds earnings for about 14 days after delivery.',
  ],
  71: ['Study pause lifts on 1 Mar 2027, or earlier if $500 was received.'],
  84: ['Sprint ends Sun 14 Mar 2027. Final tally and retrospective due.'],
};

// Tasks the guide does not contain. Added by the agreed spec (Day 22 static reminder); source: 'added'.
const ADDED_TASKS: Record<number, RawRow> = {
  22: ['L', 'admin', 0, 'Reminder: if any work has begun, send the Learn2Earn written declaration now (14-day rule).', 'DUC', undefined, undefined],
};

const DEVICE_CODE: Record<string, Device> = { L: 'LAPTOP', E: 'EITHER', P: 'PHONE' };
const DEVICE_RANK: Record<Device, number> = { LAPTOP: 0, EITHER: 1, PHONE: 2 };
const FIELD_CODE: Record<string, DerivedField> = { D: 'device', U: 'duration', C: 'category', V: 'evidence' };

export function phaseForDay(n: number): 0 | 1 | 2 | 3 {
  if (n <= 7) return 0;
  if (n <= 28) return 1;
  if (n <= 56) return 2;
  return 3;
}

export function seasonForDay(n: number): 1 | 2 {
  return n >= SEASON_2_START_DAY ? 2 : 1;
}

export function weekForDay(n: number): number {
  return Math.ceil(n / 7);
}

function bannerFor(raw: RawDay, tasks: Task[]): string {
  const season = seasonForDay(raw.n);
  if (raw.hoursLabel === 'OFF') return 'Rest day. No work.';
  if (tasks.some((t) => t.category === 'checkpoint' || t.category === 'ritual')) {
    return 'Sunday review: 20 min only. Count the week, write two sentences, set next week\'s channel mix.';
  }
  if (raw.hoursLabel.startsWith('3h')) {
    return 'Deep Block: 3h. The 3-message outreach floor still applies.';
  }
  if (season === 1) {
    return 'Season 1: 4h/day Mon–Fri. 3+ new handwritten messages every working day. Never skipped.';
  }
  return 'Season 2: 1.5h/day (30m outreach floor + 1h delivery). Study paused until $500 received or 1 Mar.';
}

function buildTask(raw: RawDay, row: RawRow, order: number, source: 'guide' | 'added'): Task {
  const [deviceCode, category, durationMin, rawTitle, derived = '', evidence, fallback] = row;
  const locked = rawTitle.includes('🔒');
  const title = rawTitle.replace(/🔒\s*/g, '').trim();
  const derivedFields = [...derived].map((c) => FIELD_CODE[c]).filter(Boolean) as DerivedField[];
  const evidencePaths = evidence ? evidence.split(' + ').map((p) => p.trim()) : undefined;

  let dynamic: DynamicSlot | undefined;
  if (title.includes('AUTO follow-ups')) dynamic = 'AUTO_FOLLOWUP';
  if (title.includes('AUTO invoice chase')) dynamic = 'AUTO_INVOICE_CHASE';

  return {
    id: `d${raw.n}-t${order}`,
    day: raw.n,
    order,
    device: DEVICE_CODE[deviceCode],
    category,
    durationMin,
    title,
    status: locked ? 'LOCKED' : 'NORMAL',
    fallback,
    evidencePath: evidencePaths?.[0],
    evidencePaths,
    dynamic,
    source,
    meta: { derived: derivedFields.length > 0, derivedFields },
  };
}

export function buildDay(raw: RawDay): DayData {
  const rows: Array<[RawRow, 'guide' | 'added']> = raw.tasks.map((r) => [r, 'guide'] as [RawRow, 'guide' | 'added']);
  if (ADDED_TASKS[raw.n]) rows.push([ADDED_TASKS[raw.n], 'added']);
  const tasks = rows.map(([row, source], i) => buildTask(raw, row, i + 1, source));
  const phase = phaseForDay(raw.n);
  const week = weekForDay(raw.n);
  return {
    day: raw.n,
    iso: isoForDayNumber(raw.n),
    dateLabel: raw.dateLabel,
    week,
    weekName: WEEK_NAMES[week],
    phase,
    phaseName: PHASE_NAMES[phase],
    season: seasonForDay(raw.n),
    hoursLabel: raw.hoursLabel,
    banner: bannerFor(raw, tasks),
    bannerDerived: true,
    keyDates: KEY_DATES[raw.n] ?? [],
    tasks,
  };
}

export const DAYS: DayData[] = RAW_DAYS.map(buildDay);

export function getDay(n: number): DayData | undefined {
  return DAYS.find((d) => d.day === n);
}

/** Display order only: Laptop, then Either, then Phone. Stable, so guide order is kept within each group. */
export function sortForDisplay(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => DEVICE_RANK[a.device] - DEVICE_RANK[b.device]);
}
