import { DAYS, dayByN } from '../../../../data/plan/days';
import type { Day, Task } from '../../../../data/plan/types';
import { CHECKPOINTS } from '../../../../data/plan/checkpoints';
import { FOLLOWUP_DAYS, INVOICE_CHASE_DAYS, OUTREACH_FLOOR } from '../../../../data/plan/planConstants';
import type { MoneyRow, RitualRow, TouchRow } from '../../../../lib/db';
import { isIsoCalendarDate, isoDateUtc } from '../../../../lib/recordDates';

const DAY_MS = 86400000;
const WEEK_MS = 7 * DAY_MS;
const SPRINT_START = Date.UTC(2026, 11, 21);

// ---------------------------------------------------------------------------
// AUTO slots (computed from logs — never hardcoded names)
// ---------------------------------------------------------------------------

/** Touches sent N days ago with no reply → due for follow-up today. */
export function followupsDue(touches: TouchRow[], today = new Date()): TouchRow[] {
  const t0 = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return touches.filter((t) => {
    if (!t.sent || t.reply || t.hired) return false;
    const sent = isoDateUtc(t.date);
    return sent !== null && FOLLOWUP_DAYS.includes((t0 - sent) / DAY_MS);
  });
}

/** Money delivered ≥3 days ago, not received → invoice chase. */
export function invoicesDue(money: MoneyRow[], today = new Date()): MoneyRow[] {
  const t0 = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return money.filter((m) => {
    if (m.status !== 'delivered') return false;
    const date = isoDateUtc(m.deliveredDate);
    return date !== null && (t0 - date) / DAY_MS >= INVOICE_CHASE_DAYS;
  });
}

// ---------------------------------------------------------------------------
// Counts (ritual autofill + checkpoints)
// ---------------------------------------------------------------------------

export function weekOfDate(iso: unknown): number | null {
  const time = isoDateUtc(iso);
  if (time === null) return null;
  const week = Math.floor((time - SPRINT_START) / WEEK_MS) + 1;
  return week >= 1 && week <= 12 ? week : null;
}

export function countsForWeek(touches: TouchRow[], money: MoneyRow[], week: number) {
  const wkTouches = touches.filter((t) => weekOfDate(t.date) === week);
  const received = money
    .filter((m) => m.status === 'received' && weekOfDate(m.receivedDate) === week)
    .reduce((a, m) => a + m.net, 0);
  return {
    touches: totalTouchesSent(wkTouches),
    replies: wkTouches.filter((t) => t.reply).length,
    hires: wkTouches.filter((t) => t.hired).length,
    received: Math.round(received * 100) / 100,
  };
}

export function totalTouchesSent(touches: TouchRow[]): number {
  return touches.filter((t) => t.sent).length;
}

export function totalReplies(touches: TouchRow[]): number {
  return touches.filter((t) => t.reply).length;
}

export function replyRateByChannel(touches: TouchRow[]): { channel: string; sent: number; replies: number; rate: number }[] {
  const map = new Map<string, { sent: number; replies: number }>();
  for (const t of touches) {
    const e = map.get(t.channel) || { sent: 0, replies: 0 };
    if (t.sent) e.sent++;
    if (t.reply) e.replies++;
    map.set(t.channel, e);
  }
  return [...map.entries()]
    .map(([channel, v]) => ({ channel, ...v, rate: v.sent ? Math.round((v.replies / v.sent) * 100) : 0 }))
    .sort((a, b) => b.rate - a.rate);
}

// ---------------------------------------------------------------------------
// Checkpoint answers (Section 9)
// ---------------------------------------------------------------------------

export type Answer = { state: 'PASS' | 'NOT YET' | 'PENDING'; detail: string; branch?: string };

export function checkpointAnswer(
  dayN: number,
  touches: TouchRow[],
  money: MoneyRow[],
  rituals: RitualRow[],
  today = new Date(),
  completion: Readonly<Record<string, { done: boolean } | undefined>> = {},
): Answer {
  const cp = CHECKPOINTS.find((c) => c.day === dayN);
  const day = dayByN(dayN);
  const [y, m, d] = day.date.split('-').map(Number);
  const cpTime = Date.UTC(y, m - 1, d);
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  if (now < cpTime) return { state: 'PENDING', detail: `Checkpoint is ${day.date} — not yet reached.` };

  const received = money.filter((r) => r.status === 'received').reduce((a, r) => a + r.net, 0);
  const round2 = Math.round(received * 100) / 100;

  switch (dayN) {
    case 7: {
      const n = totalTouchesSent(touches);
      const confirmed = Boolean(completion['d07-t2']?.done);
      return {
        state: n >= 10 && confirmed ? 'PASS' : 'NOT YET',
        detail: `${n}/10 messages sent. ${confirmed
          ? 'Manual gate marked complete.'
          : 'Confirm portfolio, payout, Fiverr and support email on the Day 7 gate task.'}`,
      };
    }
    case 14: {
      const n = totalTouchesSent(touches);
      return { state: n >= 30 ? 'PASS' : 'NOT YET', detail: `${n} touches sent (need 30+).` };
    }
    case 21: {
      const r3 = rituals.find((x) => x.week === 3);
      const done = Boolean(r3 && r3.nextChannelMix.trim());
      return { state: done ? 'PASS' : 'NOT YET', detail: done ? 'Channel mix recorded for week 3.' : 'Channel comparison not recorded — do it now, before week 4.' };
    }
    case 28: {
      const replies = touches.filter((t) => t.reply || t.status === 'replied' || t.status === 'chat' || t.hired).length;
      const hires = touches.filter((t) => t.hired).length;
      const chats = touches.some((t) => t.status === 'chat');
      if (replies === 0) return { state: 'NOT YET', detail: 'Zero replies.', branch: 'Zero replies' };
      if (hires === 0 && chats) return { state: 'NOT YET', detail: 'Chats but no closes.', branch: 'Chats but no closes' };
      if (hires === 0) return { state: 'NOT YET', detail: `${replies} replies, no hires.`, branch: 'Replies but no hires' };
      return { state: 'PASS', detail: `${replies} replies, ${hires} hire(s).` };
    }
    case 42: {
      const convo = money.some((r) => r.status === 'conversation' && r.gross >= 150);
      const got100 = round2 >= 100;
      return {
        state: convo && got100 ? 'PASS' : 'NOT YET',
        detail: `$150+ conversation: ${convo ? 'yes' : 'no'} · received $${round2} (need $100+).`,
        branch: convo || got100 ? undefined : 'Both NO',
      };
    }
    case 56:
      return { state: round2 >= 150 ? 'PASS' : 'NOT YET', detail: `$${round2} received (need $150+).` };
    case 70: {
      const open = money.filter(
        (r) => r.platform === 'Fiverr' && r.status !== 'conversation'
          && (r.status === 'active' || !isIsoCalendarDate(r.deliveredDate) || r.deliveredDate > day.date),
      );
      return {
        state: open.length === 0 ? 'PASS' : 'NOT YET',
        detail: open.length === 0
          ? 'Every logged Fiverr job was delivered by Feb 28 (excluding conversations).'
          : `${open.length} Fiverr job(s) still open, missing a valid delivery date, or delivered after Feb 28.`,
        branch: open.length === 0 ? undefined : 'NO',
      };
    }
    case 84: {
      const s = round2 >= 300 ? 'PASS' : 'NOT YET';
      return { state: s, detail: `Final tally: $${round2} received vs $300 success / $500 stretch.` };
    }
    default:
      return { state: 'PENDING', detail: cp?.question ?? '' };
  }
}

// ---------------------------------------------------------------------------
// Outreach floor + AUTO slot presence helpers
// ---------------------------------------------------------------------------

export function localIso(today = new Date()): string {
  const p = (x: number) => String(x).padStart(2, '0');
  return `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}`;
}

export function floorMetToday(touches: TouchRow[], today = new Date()): boolean {
  const iso = localIso(today);
  return touches.filter((t) => t.date === iso && t.sent).length >= OUTREACH_FLOOR;
}

// ---------------------------------------------------------------------------
// Scenario variants for Season-2 days (Section 8: A / B / C)
// Base tasks = Scenario B (as written). A extends delivery time; C restores
// the 4-hour Season-1 template (study hour returns).
// ---------------------------------------------------------------------------

export function tasksForScenario(day: Day, scenario: 'A' | 'B' | 'C'): Task[] {
  if (day.season === 1 || scenario === 'B' || day.type !== 'work') return day.tasks;

  if (scenario === 'A') {
    // 2–2.5h: 30-min floor + 90–120 delivery/proposals
    return day.tasks.map((t) =>
      t.cat === 'client' || t.cat === 'proposal' ? { ...t, minutes: Math.max(t.minutes, 90) } : t,
    );
  }

  // Keep canonical tasks (and all their attachments) in their original order.
  // The additional work block must never inherit a canonical ID, gate, or evidence.
  if (!day.tasks.length) return day.tasks;
  const dayId = `d${String(day.n).padStart(2, '0')}`;
  const floor = day.tasks.find((t) => t.cat === 'outreach' && t.device === 'laptop');
  const proposal = day.tasks.find((t) => t.cat === 'proposal' && t.device !== 'phone');
  const client = day.tasks.find((t) => t.cat === 'client' && t.device !== 'phone');
  const extraWork = (block: 'h2' | 'h3'): Task => ({
    id: `${dayId}-c-${block}-work`,
    title: block === 'h2' ? 'H2: client work.' : 'H3: client work or proposal prep.',
    detail: 'Extra work time in Scenario C.',
    device: 'laptop', cat: 'client', minutes: 60, gated: true,
    fallback: block === 'h2' ? 'Outreach + portfolio.' : 'Proposal prep, outreach or portfolio.',
  });
  const out = day.tasks.filter((t) => t.device !== 'phone').flatMap((t): Task[] => {
    if (t === floor) return [{ ...t, minutes: 60, title: 'H1: 3 new messages + AUTO follow-ups.', auto: 'followups' }];
    if (t === proposal) return client ? [{ ...t, minutes: 60 }] : [extraWork('h2'), { ...t, minutes: 60 }];
    if (t === client) return proposal ? [{ ...t, minutes: 60 }] : [{ ...t, minutes: 60 }, extraWork('h3')];
    return [t];
  });
  out.push({
    id: `${dayId}-study`, // existing, unambiguous Scenario C ID
    title: 'H4: study (1h cap) or polish (30m cap).', detail: 'Scenario C restores the study hour.',
    device: 'either', cat: 'study', minutes: 60,
  });
  return [...out, ...day.tasks.filter((t) => t.device === 'phone')];
}

export function hoursForScenario(day: Day, scenario: 'A' | 'B' | 'C'): string {
  if (day.season === 1 || day.type !== 'work') return day.hours;
  return scenario === 'C' ? '4h' : scenario === 'A' ? '2.5h' : day.hours;
}

export function isDayEmpty(day: Day): boolean {
  return day.tasks.length === 0 && day.type !== 'off';
}

export { DAYS };
