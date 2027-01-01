/** Static plan constants — Shopify Freelance Master Plan v3.1. */

export const ANCHOR = '2026-12-21';       // Day 1 (Mon)
export const DAY1_DATE = ANCHOR;
export const PHASE_TEXT: Record<number, string> = {
  0: 'Phase 0 — setup',
  1: 'Phase 1 — platform build',
  2: 'Phase 2 — first $300',
  3: 'Phase 3 — close & count',
};
export const TOTAL_DAYS = 84;             // Day 84 = 2027-03-14 (Sun)

/** Shopify Partner referral link (guide Rule 11). Placeholder until the real ID is set. */
export const SHOPIFY_REFERRAL_LINK = 'https://shopify.pxf.io/[YOUR-REFERRAL-ID]';

export const TARGET_SUCCESS = 300;        // received net — success line
export const TARGET_STRETCH = 500;        // received net — stretch line

/** Platform fee percentages (auto, editable in Money log). */
export const FEES: Record<string, number> = {
  Fiverr: 20,
  Upwork: 10,
  Direct: 0,
  'Upwork Direct Contracts': 5,
};
export const PLATFORMS = Object.keys(FEES);

/** Outreach channels. WhatsApp is not offered: it is banned for cold outreach to strangers. Older rows keep their channel. */
export const CHANNELS = ['Email', 'LinkedIn', 'Instagram', 'Forum', 'Other'];
export const TOUCH_STATUSES = ['sent', 'replied', 'chat', 'hired', 'closed', 'ghost'];
export const MONEY_STATUSES = ['conversation', 'active', 'delivered', 'received'];

/** ≥3 new handwritten messages every working day (Mon–Sat). Sunday exempt. */
export const OUTREACH_FLOOR = 3;

/** AUTO slot rules. */
export const FOLLOWUP_DAYS = [3, 7];      // day-3 and day-7 follow-ups
export const INVOICE_CHASE_DAYS = 3;      // delivered ≥3 days unpaid

/** Checkpoint Sundays (day numbers). */
export const CHECKPOINT_DAYS = [7, 14, 21, 28, 42, 56, 70, 84];

/** Key dates injected by the plan (day → note). */
export const KEY_DATES: Record<number, string> = {
  1: 'Sprint starts · Learn2Earn email',
  2: 'Fiverr verified (done) · payout · clauses',
  3: '10 stores · 10 messages',
  4: 'Holiday silence begins',
  5: 'OFF — Christmas',
  7: 'Phase 0 gate checkpoint',
  8: 'Phase 1 starts',
  12: 'OFF — New Year',
  14: 'Week 2 checkpoint',
  15: 'Learn2Earn follow-up if no reply',
  20: 'Testimonial sprint final push',
  21: 'Week 3 checkpoint · testimonial deadline',
  22: 'Learn2Earn SIGNING DEADLINE',
  28: 'Week 4 checkpoint',
  29: 'Phase 2 · start quoting $150+',
  34: '',
  41: 'Finish small jobs before 1 Feb',
  42: 'Week 6 checkpoint · Season 1 ends',
  43: 'Season 2 starts · stipend ends · pick scenario',
  56: 'Week 8 checkpoint',
  57: 'Phase 3 starts',
  64: 'Week 10 · outreach + platform alternatives',
  69: 'Deep block · outreach + platform alternatives',
  70: 'Week 10 · checkpoint',
  71: 'Study-pause lift check ($500 or 1 Mar)',
  83: 'Retrospective prep',
  84: 'Week 12 · FINAL TALLY + retrospective',
};

/** Phase boundaries (day numbers). */
export const PHASE_OF = (n: number): 0 | 1 | 2 | 3 =>
  n <= 7 ? 0 : n <= 28 ? 1 : n <= 56 ? 2 : 3;

/** Season boundary: before 1 Feb 2027 = Season 1 (Day 42), from 1 Feb = Season 2. */
export const SEASON_OF = (n: number): 1 | 2 => (n <= 42 ? 1 : 2);

/** Folder tree (renamable in Settings). */
export const FOLDERS: Record<string, string> = {
  '01-admin': '01-admin',
  '02-proof': '02-proof',
  '03-outreach': '03-outreach',
  '04-money': '04-money',
  '05-learn': '05-learn',
  '06-checkpoints': '06-checkpoints',
};
export const ROOT_NAME = 'sprint';
export const FOLDER_KEYS = Object.keys(FOLDERS);

/** Season-2 scenario hour labels. */
export const SCENARIO_HOURS: Record<'A' | 'B' | 'C', string> = {
  A: '2.5h',
  B: '1.5h',
  C: '4h',
};
