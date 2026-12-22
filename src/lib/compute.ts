import { DAYS, dayByN } from '../data/days';
import type { Day, Task } from '../data/types';
import { CHECKPOINTS } from '../data/checkpoints';
import { FOLLOWUP_DAYS, INVOICE_CHASE_DAYS, OUTREACH_FLOOR } from '../data/planConstants';
import type { MoneyRow, RitualRow, TouchRow } from './db';

// ---------------------------------------------------------------------------
// AUTO slots (computed from logs — never hardcoded names)
// ---------------------------------------------------------------------------

/** Touches sent N days ago with no reply → due for follow-up today. */
export function followupsDue(touches: TouchRow[], today = new Date()): TouchRow[] {
  const dayMs = 86400000;
  const t0 = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return touches.filter((t) => {
    if (!t.sent || t.reply || t.hired) return false;
    const [y, m, d] = t.date.split('-').map(Number);
    const sent = Date.UTC(y, m - 1, d);
    const age = Math.round((t0 - sent) / dayMs);
    return FOLLOWUP_DAYS.includes(age);
  });
}

/** Money delivered ≥3 days ago, not received → invoice chase. */
export function invoicesDue(money: MoneyRow[], today = new Date()): MoneyRow[] {
  const dayMs = 86400000;
  const t0 = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return money.filter((m) => {
    if (m.status !== 'delivered' || !m.deliveredDate) return false;
    const [y, mo, d] = m.deliveredDate.split('-').map(Number);
    const age = Math.round((t0 - Date.UTC(y, mo - 1, d)) / dayMs);
    return age >= INVOICE_CHASE_DAYS;
  });
}

// ---------------------------------------------------------------------------
// Counts (ritual autofill + checkpoints)
// ---------------------------------------------------------------------------

export function weekOfDate(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  const anchor = Date.UTC(2026, 11, 21);
  const t = Date.UTC(y, m - 1, d);
  return Math.min(12, Math.max(1, Math.floor((t - anchor) / (7 * 86400000)) + 1));
}

export function countsForWeek(touches: TouchRow[], money: MoneyRow[], week: number) {
  const from = new Date(Date.UTC(2026, 11, 21) + (week - 1) * 7 * 86400000);
  const to = new Date(from.getTime() + 7 * 86400000);
  const inWeek = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number);
    const t = Date.UTC(y, m - 1, d);
    return t >= from.getTime() && t < to.getTime();
  };
  const wkTouches = touches.filter((t) => inWeek(t.date));
  const received = money
    .filter((m) => m.status === 'received' && m.receivedDate && inWeek(m.receivedDate))
    .reduce((a, m) => a + m.net, 0);
  return {
    touches: wkTouches.length,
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
      const ok = n >= 10;
      return { state: ok ? 'PASS' : 'NOT YET', detail: `${n}/10 messages sent. Remaining gate items are manual ticks (portfolio, payout, Fiverr, email).` };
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
      const replies = totalReplies(touches);
      const hires = touches.filter((t) => t.hired).length;
      const chats = touches.filter((t) => t.status === 'chat').length;
      if (replies === 0) return { state: 'NOT YET', detail: 'Zero replies.', branch: 'Zero replies' };
      if (hires === 0) return { state: 'NOT YET', detail: `${replies} replies, no hires.`, branch: 'Replies but no hires' };
      if (chats > 0 && hires === 0) return { state: 'NOT YET', detail: 'Chats but no closes.', branch: 'Chats but no closes' };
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
        (r) => r.platform === 'Fiverr' && (r.status === 'active' || (r.status === 'delivered' && (r.deliveredDate || '') > '2027-02-28')),
      );
      return {
        state: open.length === 0 ? 'PASS' : 'NOT YET',
        detail: open.length === 0 ? 'No open Fiverr deliveries.' : `${open.length} Fiverr job(s) still open or delivered after Feb 28.`,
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

  // Scenario C — the 4-hour Season-1 template
  const floor = day.tasks.find((t) => t.cat === 'outreach' && t.device === 'laptop');
  const proposal = day.tasks.find((t) => t.cat === 'proposal');
  const client = day.tasks.find((t) => t.cat === 'client');
  const phone = day.tasks.find((t) => t.device === 'phone');
  const out: Task[] = [];
  out.push({ ...(floor ?? day.tasks[0]), minutes: 60, title: 'H1: 3 new messages + AUTO follow-ups.', auto: 'followups' });
  if (proposal) {
    out.push({ ...(client ?? proposal), minutes: 60, title: client ? client.title : 'H2: client work.', gated: true });
    out.push({ ...proposal, minutes: 60, title: proposal.title });
  } else if (client) {
    out.push({ ...client, minutes: 60 });
    out.push({ ...client, id: client.id + '-c2', minutes: 60, title: 'H3: client work or proposal prep.' });
  }
  out.push({
    id: day.tasks[0].id.replace(/-t\d+$/, '') + '-study',
    title: 'H4: study (1h cap) or polish (30m cap).', detail: 'Scenario C restores the study hour.',
    device: 'either', cat: 'study', minutes: 60,
  });
  if (phone) out.push(phone);
  return out;
}

export function hoursForScenario(day: Day, scenario: 'A' | 'B' | 'C'): string {
  if (day.season === 1 || day.type !== 'work') return day.hours;
  return scenario === 'C' ? '4h' : scenario === 'A' ? '2.5h' : day.hours;
}

export function isDayEmpty(day: Day): boolean {
  return day.tasks.length === 0 && day.type !== 'off';
}

export { DAYS };
