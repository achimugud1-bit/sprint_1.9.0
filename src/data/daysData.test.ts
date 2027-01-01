import { describe, expect, it } from 'vitest';
import { DAYS, getDay, sortForDisplay, phaseForDay, seasonForDay } from '../lib/schedule';
import { longLabel, isoForDayNumber, SPRINT_DAYS } from '../lib/dates';

const MONTHS: Record<string, string> = { Jan: 'Jan', Feb: 'Feb', Mar: 'Mar', Dec: 'Dec' };

describe('daysData: extraction integrity', () => {
  it('contains exactly 84 days in sequence, with no gaps or duplicates', () => {
    expect(DAYS).toHaveLength(SPRINT_DAYS);
    DAYS.forEach((d, i) => expect(d.day).toBe(i + 1));
  });

  it('every guide date label matches the calendar weekday, day and month', () => {
    for (const d of DAYS) {
      const [wd, dayNum, mon] = d.dateLabel.split(' ');
      const full = longLabel(isoForDayNumber(d.day)); // e.g. "Mon 21 Dec 2026"
      const [fwd, fday, fmon] = full.split(' ');
      expect({ day: d.day, wd, dayNum, mon: MONTHS[mon] }).toEqual({ day: d.day, wd: fwd, dayNum: fday, mon: fmon });
    }
  });

  it('phase and season counts match the guide structure', () => {
    const count = (p: number) => DAYS.filter((d) => d.phase === p).length;
    expect([count(0), count(1), count(2), count(3)]).toEqual([7, 21, 28, 28]);
    expect(DAYS.filter((d) => d.season === 1)).toHaveLength(42);
    expect(DAYS.filter((d) => d.season === 2)).toHaveLength(42);
    expect(phaseForDay(7)).toBe(0);
    expect(phaseForDay(8)).toBe(1);
    expect(phaseForDay(29)).toBe(2);
    expect(phaseForDay(57)).toBe(3);
    expect(seasonForDay(42)).toBe(1);
    expect(seasonForDay(43)).toBe(2);
  });

  it('every day has at least one task, with contiguous order numbers and unique ids', () => {
    const ids = new Set<string>();
    for (const d of DAYS) {
      expect(d.tasks.length).toBeGreaterThan(0);
      d.tasks.forEach((t, i) => {
        expect(t.order).toBe(i + 1);
        ids.add(t.id);
      });
    }
    expect(ids.size).toBe(DAYS.reduce((n, d) => n + d.tasks.length, 0));
  });

  it('OFF days 5 and 12 carry no timed work', () => {
    expect(getDay(5)?.hoursLabel).toBe('OFF');
    expect(getDay(12)?.hoursLabel).toBe('OFF');
    expect(getDay(5)?.tasks.every((t) => t.durationMin === 0)).toBe(true);
  });

  it('task durations stay within each day budget', () => {
    for (const d of DAYS) {
      const total = d.tasks.reduce((s, t) => s + t.durationMin, 0);
      const budget = d.hoursLabel === 'OFF' ? 0 : d.hoursLabel === '20min' ? 20 : d.hoursLabel.startsWith('3h') ? 180 : d.season === 2 ? 90 : 240;
      if (d.day === 71) {
        // Day 71 override (30m outreach + 60m delivery + 5m phone admin) totals 95m, 5m over 1.5h. Flagged in the report.
        expect(total).toBe(95);
      } else {
        expect(total, `day ${d.day}`).toBeLessThanOrEqual(budget);
      }
    }
  });

  it('Sunday checkpoints and rituals are 20 minutes', () => {
    for (const n of [7, 14, 21, 28, 35, 42, 49, 56, 63, 70, 77, 84]) {
      const d = getDay(n)!;
      expect(d.hoursLabel).toBe('20min');
      expect(d.tasks.reduce((s, t) => s + t.durationMin, 0)).toBe(20);
    }
  });

  it('Day 56 uses the corrected Week 12 goal wording', () => {
    const text = getDay(56)!.keyDates.join(' ');
    expect(text).toContain('by the end of the sprint (Week 12)');
    expect(text).not.toContain('week 14');
  });

  it('Day 71 uses the corrected study-pause rule and keeps the 30m outreach floor', () => {
    const d = getDay(71)!;
    const study = d.tasks.find((t) => t.title.startsWith('Study-pause lift check'))!;
    expect(study.title).toContain('The pause lifts today');
    expect(study.title).not.toContain('keep study paused');
    const outreach = d.tasks.find((t) => t.category === 'outreach')!;
    expect(outreach.durationMin).toBe(30);
  });

  it('Day 84 evidence uses CSV for the tally and Markdown for the retrospective', () => {
    const t = getDay(84)!.tasks[0];
    expect(t.evidencePaths).toEqual([
      'sprint/06-checkpoints/2027-03-14_d84_week12-final-tally.csv',
      'sprint/06-checkpoints/2027-03-14_d84_week12-retrospective.md',
    ]);
  });

  it('locked tasks are flagged, carry their fallback where the guide gives one, and are stripped of the lock emoji', () => {
    const locked = DAYS.flatMap((d) => d.tasks).filter((t) => t.status === 'LOCKED');
    // 50 lock markers in the data file; one is in the header comment, so 49 locked tasks.
    expect(locked.length).toBe(49);
    expect(locked.some((t) => t.title.includes('🔒'))).toBe(false);
    const withFallback = locked.filter((t) => t.fallback);
    expect(withFallback.length).toBeGreaterThan(30);
  });

  it('AUTO follow-up and invoice-chase tasks are marked as dynamic slots', () => {
    const all = DAYS.flatMap((d) => d.tasks);
    expect(all.some((t) => t.dynamic === 'AUTO_FOLLOWUP')).toBe(true);
    expect(all.some((t) => t.dynamic === 'AUTO_INVOICE_CHASE')).toBe(true);
  });

  it('Day 22 carries the static Learn2Earn reminder, marked as added', () => {
    const added = getDay(22)!.tasks.filter((t) => t.source === 'added');
    expect(added).toHaveLength(1);
    expect(added[0].title).toContain('Learn2Earn written declaration');
  });

  it('device tags are derived only where the guide does not state them', () => {
    const phoneExplicit = getDay(1)!.tasks.find((t) => t.title.startsWith('Check Fiverr'))!;
    expect(phoneExplicit.device).toBe('PHONE');
    expect(phoneExplicit.meta.derivedFields).not.toContain('device');
    const derived = getDay(1)!.tasks.find((t) => t.title.startsWith('Build tracking'))!;
    expect(derived.meta.derived).toBe(true);
    expect(derived.meta.derivedFields).toContain('device');
  });

  it('display sort is Laptop, then Either, then Phone, and keeps guide order within a group', () => {
    for (const d of DAYS) {
      const sorted = sortForDisplay(d.tasks);
      const rank = (x: string) => (x === 'LAPTOP' ? 0 : x === 'EITHER' ? 1 : 2);
      for (let i = 1; i < sorted.length; i++) {
        expect(rank(sorted[i - 1].device)).toBeLessThanOrEqual(rank(sorted[i].device));
      }
      // Guide order (the data) is untouched by sorting.
      expect(d.tasks.map((t) => t.order)).toEqual(d.tasks.map((_, i) => i + 1));
    }
  });
});
