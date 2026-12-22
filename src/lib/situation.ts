/** What is going on right now, as short lines for the assistant. Pure, unit-tested. */
import { dayByN } from '../data/days';
import { CHECKPOINT_DAYS, KEY_DATES, OUTREACH_FLOOR } from '../data/planConstants';
import { followupsDue, invoicesDue, localIso, tasksForScenario } from './compute';
import type { MoneyRow, RitualRow, TouchRow } from './db';

export interface SituationInput {
  today: Date;
  todayN: number;
  selectedDay: number;
  scenario: 'A' | 'B' | 'C';
  clearance: boolean;
  completion: Record<string, { done: boolean } | undefined>;
  touches: TouchRow[];
  money: MoneyRow[];
  rituals: RitualRow[];
  evidenceSlotIds: string[];
}

export function taskLines(dayN: number, s: SituationInput): string[] {
  return tasksForScenario(dayByN(dayN), s.scenario).map((t) => {
    const locked = Boolean(t.gated) && !s.clearance;
    const state = s.completion[t.id]?.done ? 'DONE' : locked ? 'LOCKED' : 'open';
    const missing = (t.evidence ?? []).filter((e) => !s.evidenceSlotIds.includes(e.id));
    return `${t.id} [${state}] ${t.title} (${t.minutes} min, ${t.device})`
      + (locked && t.fallback ? ` | do instead: ${t.fallback}` : '')
      + (missing.length ? ` | evidence missing: ${missing.map((e) => `${e.id}=${e.label}`).join(', ')}` : '');
  });
}

export function situation(s: SituationInput): string {
  const iso = localIso(s.today);
  const day = dayByN(s.todayN);
  const sent = s.touches.filter((t) => t.date === iso && t.sent).length;
  const follow = followupsDue(s.touches, s.today);
  const invoices = invoicesDue(s.money, s.today);
  const cp = CHECKPOINT_DAYS.find((n) => n >= s.todayN) ?? 84;
  const lines = [
    `Today is ${iso}, plan day ${s.todayN} of 84 (${day.weekday}, week ${day.week}, ${day.type}).`,
    s.selectedDay !== s.todayN ? `He is viewing day ${s.selectedDay}, not today.` : '',
    iso < dayByN(1).date ? 'The sprint has not started yet.' : '',
    KEY_DATES[s.todayN] ? `Key date: ${KEY_DATES[s.todayN]}.` : '',
    `Messages sent today: ${sent} of ${OUTREACH_FLOOR} floor${day.weekday === 'Sun' ? ' (Sunday exempt)' : ''}.`,
    `Follow-ups due: ${follow.length ? follow.map((t) => t.target).slice(0, 8).join(', ') : 'none'}.`,
    `Unpaid jobs to chase: ${invoices.length ? invoices.map((m) => m.job).slice(0, 8).join(', ') : 'none'}.`,
    `Sunday ritual for week ${day.week}: ${s.rituals.some((r) => r.week === day.week) ? 'saved' : 'not saved'}.`,
    `Next checkpoint: day ${cp} (${dayByN(cp).date}).`,
    `Client-work clearance: ${s.clearance ? 'ON' : 'OFF'}. Season-2 scenario: ${s.scenario}.`,
    `Today's tasks:\n${taskLines(s.todayN, s).join('\n') || 'rest day'}`,
  ];
  if (s.selectedDay !== s.todayN) {
    lines.push(`Tasks on the viewed day:\n${taskLines(s.selectedDay, s).join('\n') || 'rest day'}`);
  }
  return lines.filter(Boolean).join('\n');
}
