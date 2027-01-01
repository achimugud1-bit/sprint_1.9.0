import type { Day } from './types';
import { DAYS_1_28 } from './days-1-28';
import { DAYS_29_56 } from './days-29-56';
import { DAYS_57_84 } from './days-57-84';

/** All 84 days, embedded literally from plan Parts 1–3. */
export const DAYS: Day[] = [...DAYS_1_28, ...DAYS_29_56, ...DAYS_57_84];

// ---------------------------------------------------------------------------
// Build-time assertions (Appendix D, items 1–7). Vite/esbuild evaluates these
// at bundle time; a violation throws and fails `npm run build`.
// ---------------------------------------------------------------------------
function assertPlan(days: Day[]): void {
  if (days.length !== 84) throw new Error(`expected 84 days, got ${days.length}`);

  const anchor = Date.UTC(2026, 11, 21); // 2026-12-21
  for (let i = 0; i < 84; i++) {
    const d = days[i];
    if (d.n !== i + 1) throw new Error(`day index mismatch at ${i}: n=${d.n}`);
    const expect = new Date(anchor + i * 86400000).toISOString().slice(0, 10);
    if (d.date !== expect) throw new Error(`date gap at day ${d.n}: ${d.date} != ${expect}`);
    if (!d.tasks || d.tasks.length === 0) {
      if (d.type !== 'off') throw new Error(`day ${d.n} has no tasks`);
    }
    const phase = d.n <= 7 ? 0 : d.n <= 28 ? 1 : d.n <= 56 ? 2 : 3;
    if (d.phase !== phase) throw new Error(`phase wrong on day ${d.n}`);
    const season = d.n <= 42 ? 1 : 2;
    if (d.season !== season) throw new Error(`season wrong on day ${d.n}`);
  }

  // Off days (25 Dec, 1 Jan)
  if (days[4].type !== 'off' || days[11].type !== 'off') {
    throw new Error('rest days missing or wrong');
  }

  // All 8 checkpoint Sundays on the correct dates
  const checkpoints = [7, 14, 21, 28, 42, 56, 70, 84];
  for (const n of checkpoints) {
    if (days[n - 1].type !== 'checkpoint') throw new Error(`day ${n} must be a checkpoint`);
  }

  // Weekday sanity: Day 1 = Mon … Day 84 = Sun
  const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  for (let i = 0; i < 84; i++) {
    if (days[i].weekday !== names[i % 7]) throw new Error(`weekday wrong on day ${days[i].n}`);
  }
}

assertPlan(DAYS);

export const dayByN = (n: number): Day => DAYS[n - 1];

/**
 * Day the app treats as "today". A valid override (1–84, set in Settings) wins;
 * otherwise the real calendar date decides. Plan dates are never changed.
 */
export function activeDayNumber(override: number | null | undefined, now: Date = new Date()): number {
  if (Number.isInteger(override) && (override as number) >= 1 && (override as number) <= 84) return override as number;
  return currentDayNumber(now);
}

/** Today's day number within the sprint window, clamped to 1..84. */
export function currentDayNumber(now: Date = new Date()): number {
  const anchor = Date.UTC(2026, 11, 21);
  const t = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.floor((t - anchor) / 86400000) + 1;
  return Math.min(84, Math.max(1, diff));
}
