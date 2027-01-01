// Pure date helpers. All calendar maths is done in UTC on ISO dates (YYYY-MM-DD)
// so that device time zones cannot shift a day.

export const SPRINT_START_ISO = '2026-12-21';
export const SPRINT_DAYS = 84;
export const SEASON_2_START_DAY = 43;
export const STUDY_PAUSE_LIFT_ISO = '2027-03-01';
export const FIVERR_CUTOFF_DAY = 70;

const MS_PER_DAY = 86_400_000;

export function parseIso(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatIso(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIso(iso: string, days: number): string {
  return formatIso(new Date(parseIso(iso).getTime() + days * MS_PER_DAY));
}

/** Whole days from `fromIso` to `toIso` (positive when `toIso` is later). */
export function diffDaysIso(fromIso: string, toIso: string): number {
  return Math.round((parseIso(toIso).getTime() - parseIso(fromIso).getTime()) / MS_PER_DAY);
}

/** Sprint day number for an ISO date, or null when outside days 1–84. */
export function dayNumberForIso(iso: string): number | null {
  const n = diffDaysIso(SPRINT_START_ISO, iso) + 1;
  return n >= 1 && n <= SPRINT_DAYS ? n : null;
}

export function isoForDayNumber(n: number): string {
  return addDaysIso(SPRINT_START_ISO, n - 1);
}

/** Today's date on the device clock, as a local calendar date. */
export function todayIso(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Label in the guide's style, e.g. "Mon 21 Dec 2026". */
export function longLabel(iso: string): string {
  const d = parseIso(iso);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Short label as written in the guide, e.g. "Mon 21 Dec". */
export function shortLabel(iso: string): string {
  const d = parseIso(iso);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
