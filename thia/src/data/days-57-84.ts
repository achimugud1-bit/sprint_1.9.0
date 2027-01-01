import type { Day } from './types';
import { ev, tk } from './days-helpers';

/** PART 3 — Weeks 9–12 (Days 57–84), embedded literally from the plan. */
export const DAYS_57_84: Day[] = [
  {
    n: 57, date: '2027-02-15', weekday: 'Mon', week: 9, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Phase 3 starts.', '1.5h template (Scenario B base).', 'Push to close $150-250 jobs.'],
    keyDate: 'Phase 3 begins.',
    tasks: [
      tk(57, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', 'Never skipped.', { auto: 'followups' }),
      tk(57, 2, 'laptop', 'client', 60, 'Client delivery or follow up on $150+ quotes.', 'Gated if no clearance. Fallback: outreach + portfolio.',
        { gated: true, fallback: 'Outreach + portfolio.', evidence: [ev(57, 2, 1, '02-proof', 'client-work', 'Client work screenshot')] }),
      tk(57, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 58, date: '2027-02-16', weekday: 'Tue', week: 9, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.'],
    tasks: [
      tk(58, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(58, 2, 'laptop', 'client', 60, 'Client delivery.', 'Gated if no clearance.',
        { gated: true, fallback: 'Outreach + portfolio.', evidence: [ev(58, 2, 1, '02-proof', 'client-work', 'Client work screenshot')] }),
      tk(58, 3, 'phone', 'outreach', 10, 'Log touches; check replies; AUTO invoice chase.', '', { auto: 'invoices' }),
    ],
  },
  {
    n: 59, date: '2027-02-17', weekday: 'Wed', week: 9, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.', 'Proposal day.'],
    tasks: [
      tk(59, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(59, 2, 'laptop', 'proposal', 60, 'Upwork proposal #1 (week 9) or direct client quote.', ''),
      tk(59, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 60, date: '2027-02-18', weekday: 'Thu', week: 9, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.'],
    tasks: [
      tk(60, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(60, 2, 'laptop', 'client', 60, 'Client delivery.', 'Gated if no clearance.',
        { gated: true, fallback: 'Outreach + portfolio.' }),
      tk(60, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 61, date: '2027-02-19', weekday: 'Fri', week: 9, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.', 'Proposal day.'],
    tasks: [
      tk(61, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(61, 2, 'laptop', 'proposal', 60, 'Upwork proposal #2 (week 9) or direct client quote.', ''),
      tk(61, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 62, date: '2027-02-20', weekday: 'Sat', week: 9, phase: 3, season: 2, type: 'deep', hours: '3h',
    banner: ['Saturday 3-hour deep block + floor.'],
    tasks: [
      tk(62, 1, 'laptop', 'client', 120, 'Deep block: clear all open jobs and update portfolio.',
        'Fallback if locked: portfolio + outreach.',
        { gated: true, fallback: 'Portfolio + outreach.', evidence: [ev(62, 1, 1, '02-proof', 'portfolio-update', 'Portfolio update screenshot')] }),
      tk(62, 2, 'either', 'outreach', 45, '3 new messages (floor) + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(62, 3, 'laptop', 'proposal', 15, 'Optional proposal #3.', ''),
      tk(62, 4, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 63, date: '2027-02-21', weekday: 'Sun', week: 9, phase: 3, season: 2, type: 'review', hours: '20min',
    banner: ['Sunday review only.'],
    tasks: [
      tk(63, 1, 'either', 'ritual', 20, 'Sunday ritual:',
        'Count the week; write two sentences; set next week\'s channel mix.',
        { evidence: [ev(63, 1, 1, '06-checkpoints', 'week9-ritual', 'Week 9 ritual CSV', 'csv', true)] }),
    ],
  },
  {
    n: 64, date: '2027-02-22', weekday: 'Mon', week: 10, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Week 10 begins.', 'FIVERR DELIVERY COUNTDOWN: all Fiverr jobs must be delivered by Feb 28 (Day 70) to count as received by Week 12.'],
    keyDate: 'Fiverr delivery countdown starts.',
    tasks: [
      tk(64, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(64, 2, 'laptop', 'client', 60, 'Client delivery (prioritize Fiverr jobs).', 'Gated if no clearance.',
        { gated: true, fallback: 'Outreach + portfolio.', evidence: [ev(64, 2, 1, '04-money', 'fiverr-delivery', 'Fiverr delivery screenshot')] }),
      tk(64, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 65, date: '2027-02-23', weekday: 'Tue', week: 10, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.'],
    tasks: [
      tk(65, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(65, 2, 'laptop', 'client', 60, 'Client delivery (prioritize Fiverr).', 'Gated if no clearance.',
        { gated: true, fallback: 'Outreach + portfolio.' }),
      tk(65, 3, 'phone', 'outreach', 10, 'Log touches; check replies; AUTO invoice chase.', '', { auto: 'invoices' }),
    ],
  },
  {
    n: 66, date: '2027-02-24', weekday: 'Wed', week: 10, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.', 'Proposal day.'],
    tasks: [
      tk(66, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(66, 2, 'laptop', 'proposal', 60, 'Upwork proposal #1 (week 10) or direct client quote.', ''),
      tk(66, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 67, date: '2027-02-25', weekday: 'Thu', week: 10, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.'],
    tasks: [
      tk(67, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(67, 2, 'laptop', 'client', 60, 'Client delivery (prioritize Fiverr).', 'Gated if no clearance.',
        { gated: true, fallback: 'Outreach + portfolio.' }),
      tk(67, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 68, date: '2027-02-26', weekday: 'Fri', week: 10, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.', 'Proposal day.'],
    tasks: [
      tk(68, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(68, 2, 'laptop', 'proposal', 60, 'Upwork proposal #2 (week 10) or direct client quote.', ''),
      tk(68, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 69, date: '2027-02-27', weekday: 'Sat', week: 10, phase: 3, season: 2, type: 'deep', hours: '3h',
    banner: ['Saturday 3-hour deep block + floor.', 'LAST CHANCE to deliver Fiverr jobs tomorrow (Feb 28 = Day 70, last delivery day).'],
    tasks: [
      tk(69, 1, 'laptop', 'client', 120, 'Deep block: deliver ALL remaining Fiverr jobs today or tomorrow.',
        'Fallback if locked: portfolio + outreach.',
        { gated: true, fallback: 'Portfolio + outreach.', evidence: [ev(69, 1, 1, '04-money', 'fiverr-jobs-delivered', 'Fiverr jobs delivered CSV', 'csv')] }),
      tk(69, 2, 'either', 'outreach', 45, '3 new messages (floor) + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(69, 3, 'laptop', 'proposal', 15, 'Optional proposal #3.', ''),
      tk(69, 4, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 70, date: '2027-02-28', weekday: 'Sun', week: 10, phase: 3, season: 2, type: 'checkpoint', hours: '20min',
    banner: ['Sunday review only.', 'WEEK 10 CHECKPOINT.', 'LAST FIVERR DELIVERY DAY.'],
    keyDate: 'Week 10 checkpoint. Last Fiverr delivery day.',
    tasks: [
      tk(70, 1, 'either', 'ritual', 12, 'Sunday ritual', '(counts + two sentences + next-week channel mix).'),
      tk(70, 2, 'either', 'checkpoint', 8, 'Week 10 question: All Fiverr jobs delivered?',
        'AUTO-computed (no Fiverr money with delivered_date null or > Feb 28). If NO: "Any Fiverr job delivered after today will not clear the 14-day hold before Week 12 ends. It will not count as received money."',
        { evidence: [ev(70, 2, 1, '06-checkpoints', 'week10', 'Week 10 checkpoint CSV', 'csv', true)] }),
    ],
  },
  {
    n: 71, date: '2027-03-01', weekday: 'Mon', week: 11, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Week 11 begins.', 'Study-pause lift check: if $500 received OR it\'s March 1, the study pause (CS50/freeCodeCamp) lifts. If neither, keep study paused until $500 or Week 12 ends.'],
    keyDate: 'Study-pause lift check.',
    tasks: [
      tk(71, 1, 'laptop', 'admin', 10, 'Check money log: is $500 received?',
        'If yes, lift the study pause. If no, keep study paused until Week 12 ends.',
        { evidence: [ev(71, 1, 1, '05-learn', 'study-pause-check', 'Study-pause check screenshot', 'img', true)] }),
      tk(71, 2, 'laptop', 'outreach', 20, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(71, 3, 'laptop', 'client', 60, 'Client delivery or follow up on quotes.', 'Gated if no clearance.',
        { gated: true, fallback: 'Outreach + portfolio.', evidence: [ev(71, 3, 1, '02-proof', 'client-work', 'Client work screenshot')] }),
      tk(71, 4, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 72, date: '2027-03-02', weekday: 'Tue', week: 11, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.'],
    tasks: [
      tk(72, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(72, 2, 'laptop', 'client', 60, 'Client delivery.', 'Gated if no clearance.',
        { gated: true, fallback: 'Outreach + portfolio.' }),
      tk(72, 3, 'phone', 'outreach', 10, 'Log touches; check replies; AUTO invoice chase.', '', { auto: 'invoices' }),
    ],
  },
  {
    n: 73, date: '2027-03-03', weekday: 'Wed', week: 11, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.', 'Proposal day.'],
    tasks: [
      tk(73, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(73, 2, 'laptop', 'proposal', 60, 'Upwork proposal #1 (week 11) or direct client quote.', ''),
      tk(73, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 74, date: '2027-03-04', weekday: 'Thu', week: 11, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.'],
    tasks: [
      tk(74, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(74, 2, 'laptop', 'client', 60, 'Client delivery.', 'Gated if no clearance.',
        { gated: true, fallback: 'Outreach + portfolio.' }),
      tk(74, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 75, date: '2027-03-05', weekday: 'Fri', week: 11, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.', 'Proposal day.'],
    tasks: [
      tk(75, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(75, 2, 'laptop', 'proposal', 60, 'Upwork proposal #2 (week 11) or direct client quote.', ''),
      tk(75, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 76, date: '2027-03-06', weekday: 'Sat', week: 11, phase: 3, season: 2, type: 'deep', hours: '3h',
    banner: ['Saturday 3-hour deep block + floor.'],
    tasks: [
      tk(76, 1, 'laptop', 'client', 120, 'Deep block: deliver and close all open jobs.',
        'Fallback if locked: portfolio + outreach.',
        { gated: true, fallback: 'Portfolio + outreach.', evidence: [ev(76, 1, 1, '04-money', 'jobs-closed', 'Jobs closed CSV', 'csv')] }),
      tk(76, 2, 'either', 'outreach', 45, '3 new messages (floor) + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(76, 3, 'laptop', 'proposal', 15, 'Optional proposal #3.', ''),
      tk(76, 4, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 77, date: '2027-03-07', weekday: 'Sun', week: 11, phase: 3, season: 2, type: 'review', hours: '20min',
    banner: ['Sunday review only.'],
    tasks: [
      tk(77, 1, 'either', 'ritual', 20, 'Sunday ritual:',
        'Count the week; write two sentences; set next week\'s channel mix.',
        { evidence: [ev(77, 1, 1, '06-checkpoints', 'week11-ritual', 'Week 11 ritual CSV', 'csv', true)] }),
    ],
  },
  {
    n: 78, date: '2027-03-08', weekday: 'Mon', week: 12, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['FINAL WEEK.', 'Push to close any remaining $150-250 jobs.'],
    tasks: [
      tk(78, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(78, 2, 'laptop', 'client', 60, 'Client delivery or follow up on quotes.', 'Gated if no clearance.',
        { gated: true, fallback: 'Outreach + portfolio.', evidence: [ev(78, 2, 1, '02-proof', 'client-work', 'Client work screenshot')] }),
      tk(78, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 79, date: '2027-03-09', weekday: 'Tue', week: 12, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.'],
    tasks: [
      tk(79, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(79, 2, 'laptop', 'client', 60, 'Client delivery.', 'Gated if no clearance.',
        { gated: true, fallback: 'Outreach + portfolio.' }),
      tk(79, 3, 'phone', 'outreach', 10, 'Log touches; check replies; AUTO invoice chase.', '', { auto: 'invoices' }),
    ],
  },
  {
    n: 80, date: '2027-03-10', weekday: 'Wed', week: 12, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.', 'Proposal day (final proposals).'],
    tasks: [
      tk(80, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(80, 2, 'laptop', 'proposal', 60, 'Upwork proposal #1 (week 12) or direct client quote.', ''),
      tk(80, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 81, date: '2027-03-11', weekday: 'Thu', week: 12, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.'],
    tasks: [
      tk(81, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(81, 2, 'laptop', 'client', 60, 'Client delivery.', 'Gated if no clearance.',
        { gated: true, fallback: 'Outreach + portfolio.' }),
      tk(81, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 82, date: '2027-03-12', weekday: 'Fri', week: 12, phase: 3, season: 2, type: 'work', hours: '1.5h',
    banner: ['Season 2.', '1.5h template.', 'Final proposal day.'],
    tasks: [
      tk(82, 1, 'laptop', 'outreach', 30, 'Outreach floor: 3 new messages + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(82, 2, 'laptop', 'proposal', 60, 'Upwork proposal #2 (week 12) or direct client quote.', ''),
      tk(82, 3, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 83, date: '2027-03-13', weekday: 'Sat', week: 12, phase: 3, season: 2, type: 'deep', hours: '3h',
    banner: ['Saturday 3-hour deep block + floor.', 'RETROSPECTIVE PREP: begin writing the 12-week retrospective.'],
    tasks: [
      tk(83, 1, 'laptop', 'build', 120, 'Deep block: Retrospective prep.',
        'Write the 12-week retrospective: what worked, what died, what changes for the next 90 days.',
        { evidence: [ev(83, 1, 1, '06-checkpoints', 'retrospective-draft', 'Retrospective draft screenshot')] }),
      tk(83, 2, 'either', 'outreach', 45, '3 new messages (floor) + AUTO follow-ups.', '', { auto: 'followups' }),
      tk(83, 3, 'laptop', 'client', 15, 'Final deliveries.', '', { gated: true, fallback: 'Outreach + portfolio.' }),
      tk(83, 4, 'phone', 'outreach', 10, 'Log touches; check replies.', ''),
    ],
  },
  {
    n: 84, date: '2027-03-14', weekday: 'Sun', week: 12, phase: 3, season: 2, type: 'checkpoint', hours: '20min',
    banner: ['Sunday review only.', 'WEEK 12 CHECKPOINT.', 'FINAL TALLY + RETROSPECTIVE.'],
    keyDate: 'Week 12 checkpoint. Final tally.',
    tasks: [
      tk(84, 1, 'either', 'ritual', 10, 'Sunday ritual', '(final counts + two sentences).'),
      tk(84, 2, 'either', 'checkpoint', 10, 'Week 12: Final tally.',
        'Compute: received net vs $300 (success line) and vs $500 (stretch). Write the retrospective: what worked most, what died, what changes for the next 90 days.',
        { evidence: [
          ev(84, 2, 1, '06-checkpoints', 'week12-final-tally', 'Final tally CSV (required)', 'csv'),
          ev(84, 2, 2, '06-checkpoints', 'retrospective', 'Retrospective (required)'),
        ] }),
      tk(84, 3, 'phone', 'rest', 0, 'Sprint complete. Rest. Celebrate.', ''),
    ],
  },
];
