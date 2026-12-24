/** Checkpoint definitions — questions + verbatim diagnostics (Appendix B). */

export interface Checkpoint {
  day: number;              // day number of the checkpoint Sunday
  week: number;
  label: string;
  question: string;
  /** Branch diagnostics, keyed by result branch. */
  branches: { when: string; text: string }[];
}

export const CHECKPOINTS: Checkpoint[] = [
  {
    day: 7, week: 1, label: 'Phase 0 gate',
    question: 'All five confirmed: 10+ messages sent · portfolio site live · payout rails ready · Fiverr verified OR support ticket open · Learn2Earn support email sent?',
    branches: [
      { when: 'Any unchecked', text: 'Any unchecked → carry into Week 1 of Phase 1 as the first fix.' },
    ],
  },
  {
    day: 14, week: 2, label: 'Week 2',
    question: '30+ touches sent in total?',
    branches: [
      { when: 'NO', text: 'Discipline and schedule problem. Fix the block times first.' },
    ],
  },
  {
    day: 21, week: 3, label: 'Week 3',
    question: 'Channel comparison done? Best channel found and volume shifted?',
    branches: [
      { when: 'NO', text: 'Do it now, before week 4.' },
    ],
  },
  {
    day: 28, week: 4, label: 'Week 4',
    question: 'Any replies at all?',
    branches: [
      { when: 'Zero replies', text: 'Targeting or message problem. Rewrite line one of every message and change the stores you target. Do NOT cut price — you are at the floor. Change the OFFER.' },
      { when: 'Replies but no hires', text: 'Trust, price or proposal problem. Add testimonials to every message, tighten quotes, shorten proposals.' },
      { when: 'Chats but no closes', text: 'Quoting problem. Offer two price options and a tiny paid first step ($25 audit).' },
    ],
  },
  {
    day: 42, week: 6, label: 'Week 6',
    question: 'Is a $150+ job in conversation? Is $100+ RECEIVED?',
    branches: [
      { when: 'Both NO', text: 'Pivot: 100% direct outreach plus free testimonial work for two more weeks; pause Upwork spend.' },
    ],
  },
  {
    day: 56, week: 8, label: 'Week 8',
    question: '$150+ received?',
    branches: [
      { when: 'NO', text: 'Below $150 received means reset the goal honestly to $300 by week 14, or change the offer entirely. No shame, just data.' },
    ],
  },
  {
    day: 70, week: 10, label: 'Week 10',
    question: 'All Fiverr jobs delivered?',
    branches: [
      { when: 'NO', text: 'Any Fiverr job delivered after today will not clear the 14-day hold before Week 12 ends. It will not count as received money.' },
    ],
  },
  {
    day: 84, week: 12, label: 'Week 12 · FINAL TALLY',
    question: 'Final tally: received net vs $300 (success) and vs $500 (stretch). Write the retrospective: what worked, what died, what changes for the next 90 days.',
    branches: [],
  },
];
