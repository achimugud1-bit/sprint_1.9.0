import { describe, expect, it } from 'vitest';
import {
  autoFollowUps,
  canonicalName,
  hoursForScenario,
  DEFAULT_STATE,
  invoiceChases,
  logFollowUp,
  l2eEvidencePath,
  l2eStatus,
  netReceived,
  parseState,
  studyPauseStatus,
  toggleTask,
  validateEvidenceFile,
  visibleTask,
  type AppState,
  type MoneyEntry,
  type Touch,
} from './logic';
import { getDay } from './schedule';
import { addDaysIso, dayNumberForIso, isoForDayNumber, SPRINT_START_ISO } from './dates';

const lockedTask = getDay(29)!.tasks.find((t) => t.status === 'LOCKED')!;
const normalTask = getDay(29)!.tasks.find((t) => t.status === 'NORMAL')!;

describe('locked tasks and clearance', () => {
  it('shows the fallback until clearance is granted', () => {
    const v = visibleTask(lockedTask, false);
    expect(v.locked).toBe(true);
    expect(v.usingFallback).toBe(true);
    expect(v.title).toContain('Outreach + Portfolio.');
  });

  it('shows the full task once clearance is granted', () => {
    const v = visibleTask(lockedTask, true);
    expect(v.usingFallback).toBe(false);
    expect(v.title).toBe(lockedTask.title);
  });

  it('normal tasks are never replaced', () => {
    expect(visibleTask(normalTask, false).title).toBe(normalTask.title);
  });
});

describe('Learn2Earn 14-day clock', () => {
  it('does not start when only a normal task is completed', () => {
    const s = toggleTask(DEFAULT_STATE, normalTask, '2027-01-05', 't');
    expect(s.firstClientWorkIso).toBeNull();
    expect(l2eStatus(s, '2027-01-05')).toBeNull();
  });

  it('does not start when a locked task is completed without clearance', () => {
    const s = toggleTask(DEFAULT_STATE, lockedTask, '2027-01-05', 't');
    expect(s.firstClientWorkIso).toBeNull();
  });

  it('starts on the first real client task (locked task with clearance) and counts 14 days', () => {
    const cleared: AppState = { ...DEFAULT_STATE, clearance: true };
    const s = toggleTask(cleared, lockedTask, '2027-01-11', 't');
    expect(s.firstClientWorkIso).toBe('2027-01-11');
    const st = l2eStatus(s, '2027-01-13');
    expect(st?.dueIso).toBe('2027-01-25');
    expect(st?.daysLeft).toBe(12);
    expect(st?.declared).toBe(false);
  });

  it('keeps the original start date on later client work', () => {
    const cleared: AppState = { ...DEFAULT_STATE, clearance: true, firstClientWorkIso: '2027-01-11' };
    const s = toggleTask(cleared, lockedTask, '2027-02-01', 't');
    expect(s.firstClientWorkIso).toBe('2027-01-11');
  });

  it('evidence for the declaration goes to sprint/01-admin/', () => {
    expect(l2eEvidencePath('2027-01-20')).toBe('sprint/01-admin/2027-01-20_l2e-written-declaration.pdf');
  });
});

describe('AUTO follow-ups and invoice chase', () => {
  const touch = (over: Partial<Touch>): Touch => ({
    id: 'x',
    name: 'Store',
    channel: 'email',
    sentIso: '2027-01-01',
    sent: true,
    replied: false,
    ...over,
  });

  it('fires only at exactly 3 or 7 days with no reply', () => {
    const touches = [
      touch({ id: 'a', sentIso: '2027-01-01' }), // 3 days → due
      touch({ id: 'b', sentIso: '2026-12-29' }), // 7 days → due
      touch({ id: 'c', sentIso: '2027-01-02' }), // 2 days → not due
      touch({ id: 'd', sentIso: '2027-01-01', replied: true }), // replied → not due
      touch({ id: 'e', sentIso: '2027-01-01', sent: false }), // not sent → not due
      touch({ id: 'f', sentIso: '2026-12-31' }), // 5 days → not due
    ];
    const due = autoFollowUps(touches, '2027-01-04').map((x) => x.touch.id).sort();
    expect(due).toEqual(['a']);
    // On 5 Jan: 'b' (sent 29 Dec) is exactly 7 days old; 'c' (sent 2 Jan) is exactly 3 days old;
    // 'a' (sent 1 Jan) is 4 days old and not due.
    const due5 = autoFollowUps(touches, '2027-01-05').map((x) => x.touch.id).sort();
    expect(due5).toEqual(['b', 'c']);
    // On 8 Jan, 'a' reaches exactly 7 days.
    const due8 = autoFollowUps(touches, '2027-01-08').map((x) => x.touch.id).sort();
    expect(due8).toEqual(['a']);
  });

  it('a logged follow-up is not shown again for the same offset', () => {
    const touches = [touch({ id: 'a', sentIso: '2027-01-01' })];
    const s = logFollowUp({ ...DEFAULT_STATE, touches }, 'a', 3, '2027-01-04');
    expect(s.followUpLog).toHaveLength(1);
    expect(autoFollowUps(touches, '2027-01-04', s.followUpLog)).toHaveLength(0);
    expect(logFollowUp(s, 'a', 3, '2027-01-04')).toBe(s);
  });

  it('invoice chase fires for delivered, unreceived money at 3+ days', () => {
    const money: MoneyEntry[] = [
      { id: '1', client: 'A', amount: 50, status: 'delivered', deliveredIso: '2027-01-10' },
      { id: '2', client: 'B', amount: 50, status: 'delivered', deliveredIso: '2027-01-12' },
      { id: '3', client: 'C', amount: 50, status: 'received', deliveredIso: '2027-01-01' },
    ];
    const chases = invoiceChases(money, '2027-01-13').map((c) => c.entry.id);
    expect(chases).toEqual(['1']);
  });

  it('net received counts only received money', () => {
    const money: MoneyEntry[] = [
      { id: '1', client: 'A', amount: 60, status: 'received' },
      { id: '2', client: 'B', amount: 100, status: 'delivered' },
    ];
    expect(netReceived(money)).toBe(60);
  });
});

describe('Season 2 scenarios', () => {
  it('Scenario B keeps the guide hours', () => {
    expect(hoursForScenario(getDay(43)!, 'B').label).toBe('1.5h');
  });
  it('Scenario A shows 2.5h and C shows 4h in Season 2, with a placeholder note', () => {
    expect(hoursForScenario(getDay(50)!, 'A').label).toBe('2.5h');
    expect(hoursForScenario(getDay(50)!, 'C').label).toBe('4h');
    expect(hoursForScenario(getDay(50)!, 'A').note).toContain('placeholder');
  });
  it('Season 1 and OFF days are not changed by the scenario', () => {
    expect(hoursForScenario(getDay(29)!, 'A').label).toBe('4h');
    expect(hoursForScenario(getDay(5)!, 'C').label).toBe('OFF');
  });
});

describe('study pause', () => {
  it('lifts on 1 Mar 2027 regardless of earnings', () => {
    expect(studyPauseStatus(DEFAULT_STATE, '2027-02-28').lifted).toBe(false);
    expect(studyPauseStatus(DEFAULT_STATE, '2027-03-01').lifted).toBe(true);
  });

  it('lifts earlier once $500 is received', () => {
    const s: AppState = { ...DEFAULT_STATE, money: [{ id: '1', client: 'A', amount: 500, status: 'received' }] };
    expect(studyPauseStatus(s, '2027-02-10').lifted).toBe(true);
  });
});

describe('evidence naming and validation', () => {
  it('uses the exact file name from the guide path', () => {
    expect(canonicalName('sprint/02-proof/2026-12-21_d01_portfolio-screenshot.png')).toBe(
      '2026-12-21_d01_portfolio-screenshot.png',
    );
  });

  it('accepts a matching extension and rejects a different one', () => {
    const p = 'sprint/02-proof/2026-12-21_d01_portfolio-screenshot.png';
    expect(validateEvidenceFile('shot.PNG', p)).toBeNull();
    expect(validateEvidenceFile('shot.jpg', p)).not.toBeNull();
    expect(validateEvidenceFile('shot', p)).not.toBeNull();
  });
});

describe('persisted state is validated', () => {
  it('returns defaults for garbage, missing or wrong-version data', () => {
    expect(parseState(null)).toEqual(DEFAULT_STATE);
    expect(parseState('not json')).toEqual(DEFAULT_STATE);
    expect(parseState('{"version":2}')).toEqual(DEFAULT_STATE);
    expect(parseState('[]')).toEqual(DEFAULT_STATE);
  });

  it('keeps valid fields and repairs bad ones', () => {
    const s = parseState(JSON.stringify({ version: 1, completed: { a: '1' }, scenario: 'Z', clearance: 'yes' }));
    expect(s.completed).toEqual({ a: '1' });
    expect(s.scenario).toBe('B');
    expect(s.clearance).toBe(false);
  });

  it('rejects a completed map with non-string values', () => {
    const s = parseState(JSON.stringify({ version: 1, completed: { a: 1 } }));
    expect(s.completed).toEqual({});
  });
});

describe('dates', () => {
  it('maps the sprint dates correctly', () => {
    expect(isoForDayNumber(1)).toBe(SPRINT_START_ISO);
    expect(isoForDayNumber(84)).toBe('2027-03-14');
    expect(dayNumberForIso('2027-03-15')).toBeNull();
    expect(dayNumberForIso('2026-12-20')).toBeNull();
    expect(addDaysIso('2027-01-11', 14)).toBe('2027-01-25');
  });
});
