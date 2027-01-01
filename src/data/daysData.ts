// Sprint Command: the 84-day execution plan, transcribed from the
// "Sprint Command: The Complete 12-Week Execution Guide" text.
//
// Row format: [device, category, minutes, title, derivedFields, evidencePath?, fallback?]
//   device:        L = LAPTOP, E = EITHER, P = PHONE
//   derivedFields: letters marking values that were NOT stated in the guide and were
//                  derived under the agreed rules:
//                    D = device tag, U = duration, C = category, V = evidence file name
//   title:         a "🔒" prefix marks a LOCKED (client-gated) task
//   fallback:      text from "If locked: ..." when the guide gives one
//
// Tasks stay in guide order. Dashboard display sorts them Laptop → Either → Phone.
// Overrides applied: Day 56 goal wording (Week 12), Day 71 split (30m outreach,
// 60m delivery, 5m phone admin tick), Day 84 retrospective as .md.

export type RawRow = [string, string, number, string, string?, string?, string?];

export interface RawDay {
  n: number;
  dateLabel: string; // as written in the guide, e.g. "Mon 21 Dec"
  hoursLabel: string; // as written in the guide, e.g. "4h", "3h Deep Block", "20min", "OFF"
  tasks: RawRow[];
}

// Season 1 weekday template (Days 1–42): four hour-blocks of 60 minutes
// where the guide gives no explicit time. Season 2 template (Days 43–84):
// H1 outreach 30m + H2 delivery 60m, from Day 43's explicit times.

export const RAW_DAYS: RawDay[] = [
  // ───────── WEEK 1: FOUNDATION ─────────
  { n: 1, dateLabel: 'Mon 21 Dec', hoursLabel: '4h', tasks: [
    ['L', 'admin', 60, 'Build tracking sheet (Outreach + Money columns).', 'DUC'],
    ['L', 'admin', 60, 'Send Learn2Earn email asking about Clause 2.10 and outside work.', 'DUC'],
    ['L', 'build', 60, 'Start Carrd/Vercel portfolio site (LumenWick + HELP app).', 'DUCV', 'sprint/02-proof/2026-12-21_d01_portfolio-screenshot.png'],
    ['L', 'build', 60, 'Record 30-60s HELP app demo.', 'DUCV', 'sprint/02-proof/2026-12-21_d01_help-app-demo.mp4'],
    ['P', 'check', 0, 'Check Fiverr verification status.', 'UC'],
  ]},
  { n: 2, dateLabel: 'Tue 22 Dec', hoursLabel: '4h', tasks: [
    ['L', 'admin', 60, 'Complete Fiverr ID verification (NIN photo).', 'DUC'],
    ['L', 'proposal', 60, 'Upwork profile to 90%+ (3 jobs, Shopify cert, portfolio).', 'DUC'],
    ['L', 'admin', 60, 'Set up Payoneer/Wise and activate USD Receiving Account.', 'DUC'],
    ['L', 'admin', 60, 'Read & screenshot Clause 2.10 and Schedule 4 §14 from your PDF.', 'DUCV', 'sprint/01-admin/2026-12-22_d02_clause-2-10-screenshot.png'],
  ]},
  { n: 3, dateLabel: 'Wed 23 Dec', hoursLabel: '4h', tasks: [
    ['L', 'build', 60, "Publish Fiverr gig (\"Shopify audit + quick fixes\" $25/$50).", 'DUC'],
    ['E', 'outreach', 60, 'Find 10 stores with visible problems (Reddit, FB, IG). Log observations.', 'DUCV', 'sprint/03-outreach/2026-12-23_d03_store-observations.csv'],
    ['L', 'outreach', 60, 'Send 5 handwritten messages from laptop.', 'UC'],
    ['P', 'outreach', 60, 'Send 5 handwritten messages from phone. (Total 10).', 'UC'],
  ]},
  { n: 4, dateLabel: 'Thu 24 Dec', hoursLabel: '4h', tasks: [
    ['L', 'portfolio', 90, 'Portfolio polish. Write fix plans for any "yes" replies (DO NOT execute yet).', 'DUC'],
    ['E', 'outreach', 90, 'Send 5 new outreach messages.', 'DUC'],
    ['E', 'study', 60, '1h Study (CS50/fCC).', 'D'],
  ]},
  { n: 5, dateLabel: 'Fri 25 Dec', hoursLabel: 'OFF', tasks: [
    ['P', 'rest', 0, 'Christmas. Rest. No work.', 'DUC'],
    ['P', 'rest', 0, 'Optional: reply to client messages from phone only.', 'UC'],
  ]},
  { n: 6, dateLabel: 'Sat 26 Dec', hoursLabel: '3h Deep Block', tasks: [
    ['L', 'deep', 105, 'Finalize portfolio. Follow up on Day 3 messages (day-3 rule).', 'DUC'],
    ['E', 'outreach', 60, 'Send 5 new messages.', 'DUC'],
    ['E', 'study', 15, '15m Study.', 'D'],
  ]},
  { n: 7, dateLabel: 'Sun 27 Dec', hoursLabel: '20min', tasks: [
    ['P', 'checkpoint', 20, 'Phase 0 Gate: 10+ msgs sent? Portfolio live? Payout ready? Fiverr verified? Email sent?', 'D'],
  ]},

  // ───────── WEEK 2: PROOF ─────────
  { n: 8, dateLabel: 'Mon 28 Dec', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new messages + follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Free testimonial fix #1 (If cleared).', 'DUC', undefined, 'Outreach.'],
    ['L', 'proposal', 60, 'H3: Upwork proposal #1.', 'DUC'],
    ['E', 'study', 60, 'H4: 1h Study.', 'D'],
  ]},
  { n: 9, dateLabel: 'Tue 29 Dec', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new + follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Fix #1/#2.', 'DUC'],
    ['L', 'client', 60, 'H3: Deliver/prep.', 'DUC'],
    ['E', 'study', 60, 'H4: Study.', 'DU'],
  ]},
  { n: 10, dateLabel: 'Wed 30 Dec', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new + follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Fix #2.', 'DUC'],
    ['L', 'proposal', 60, 'H3: Upwork proposal #2.', 'DUC'],
    ['E', 'study', 60, 'H4: Study.', 'DU'],
  ]},
  { n: 11, dateLabel: 'Thu 31 Dec', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new + follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Continue fix.', 'DUC'],
    ['L', 'client', 60, 'H3: Deliver/prep.', 'DUC'],
    ['E', 'study', 60, 'H4: Study.', 'DU'],
  ]},
  { n: 12, dateLabel: 'Fri 1 Jan', hoursLabel: 'OFF', tasks: [
    ['P', 'rest', 0, 'New Year. Rest.', 'DUC'],
  ]},
  { n: 13, dateLabel: 'Sat 2 Jan', hoursLabel: '3h Deep Block', tasks: [
    ['L', 'deep', 120, 'Complete fixes + publish testimonials to portfolio.', 'DUC'],
    ['E', 'outreach', 30, '3 new messages.', 'DUC'],
    ['L', 'proposal', 30, 'Optional proposal.', 'DUC'],
  ]},
  { n: 14, dateLabel: 'Sun 3 Jan', hoursLabel: '20min', tasks: [
    ['P', 'checkpoint', 20, 'Week 2: 30+ touches total? If NO: Fix block times first.', 'D'],
  ]},

  // ───────── WEEK 3: PUSH ─────────
  { n: 15, dateLabel: 'Mon 4 Jan', hoursLabel: '4h', tasks: [
    ['L', 'admin', 48, 'Check Learn2Earn reply. If none, send follow-up requesting call.', 'DUC'],
    ['E', 'outreach', 48, 'H1: 3 new + follow-ups.', 'DUC'],
    ['L', 'client', 48, '🔒 H2: Testimonial fix.', 'DUC'],
    ['L', 'proposal', 48, 'H3: Upwork proposal #1 (W3).', 'DUC'],
    ['E', 'study', 48, 'H4: Study.', 'DU'],
  ]},
  { n: 16, dateLabel: 'Tue 5 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Fix.', 'DUC'],
    ['L', 'client', 60, 'H3: Deliver/prep.', 'DUC'],
    ['E', 'study', 60, 'H4: Study.', 'DU'],
  ]},
  { n: 17, dateLabel: 'Wed 6 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Fix.', 'DUC'],
    ['L', 'proposal', 60, 'H3: Upwork proposal #2 (W3).', 'DUC'],
    ['E', 'study', 60, 'H4: Study.', 'DU'],
  ]},
  { n: 18, dateLabel: 'Thu 7 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Fix.', 'DUC'],
    ['L', 'client', 60, 'H3: Deliver/prep.', 'DUC'],
    ['E', 'study', 60, 'H4: Study. Note reply rates per channel.', 'DU'],
  ]},
  { n: 19, dateLabel: 'Fri 8 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Finalize testimonial (get written quote + permission).', 'DUC'],
    ['L', 'proposal', 60, 'H3: Upwork proposal #3.', 'DUC'],
    ['E', 'study', 60, 'H4: Study.', 'DU'],
  ]},
  { n: 20, dateLabel: 'Sat 9 Jan', hoursLabel: '3h Deep Block', tasks: [
    ['L', 'deep', 120, 'Complete + publish ALL testimonials to portfolio.', 'DUC'],
    ['E', 'outreach', 60, '3 new messages.', 'DUC'],
  ]},
  { n: 21, dateLabel: 'Sun 10 Jan', hoursLabel: '20min', tasks: [
    ['P', 'checkpoint', 20, 'Week 3: Channel comparison done? Best channel found? Volume shifted? Testimonials live?', 'D'],
  ]},

  // ───────── WEEK 4: CONVERT ─────────
  { n: 22, dateLabel: 'Mon 11 Jan', hoursLabel: '4h', tasks: [
    ['L', 'admin', 48, 'SIGNING DEADLINE. Handle Learn2Earn signing. Set clearance toggle if approved.', 'DUCV', 'sprint/01-admin/2026-01-11_d22_l2e-signing.pdf'],
    ['E', 'outreach', 48, 'H1: 3 new.', 'DUC'],
    ['L', 'client', 48, '🔒 H2: First paid job ($25-$50) if cleared.', 'DUC'],
    ['L', 'proposal', 48, 'H3: Upwork proposal #1 (W4).', 'DUC'],
    ['E', 'study', 48, 'H4: Study.', 'DU'],
  ]},
  { n: 23, dateLabel: 'Tue 12 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Paid delivery (ask for review).', 'DUC'],
    ['L', 'client', 60, 'H3: Deliver/prep.', 'DUC'],
    ['E', 'study', 60, 'H4: Study.', 'DU'],
  ]},
  { n: 24, dateLabel: 'Wed 13 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Delivery.', 'DUC'],
    ['L', 'proposal', 60, 'H3: Upwork proposal #2.', 'DUC'],
    ['E', 'study', 60, 'H4: Study.', 'DU'],
  ]},
  { n: 25, dateLabel: 'Thu 14 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new. (If zero replies: rewrite line one, change targets).', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Delivery.', 'DUC'],
    ['L', 'client', 60, 'H3: Deliver/prep.', 'DUC'],
    ['E', 'study', 60, 'H4: Study.', 'DU'],
  ]},
  { n: 26, dateLabel: 'Fri 15 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Delivery.', 'DUC'],
    ['L', 'proposal', 60, 'H3: Upwork proposal #3.', 'DUC'],
    ['E', 'study', 60, 'H4: Study.', 'DU'],
  ]},
  { n: 27, dateLabel: 'Sat 16 Jan', hoursLabel: '3h Deep Block', tasks: [
    ['L', 'deep', 120, 'Close open jobs. Update portfolio. Draft $150-$250 offer for Phase 2.', 'DUC'],
    ['E', 'outreach', 60, '3 new messages.', 'DUC'],
  ]},
  { n: 28, dateLabel: 'Sun 17 Jan', hoursLabel: '20min', tasks: [
    ['P', 'checkpoint', 20, 'Week 4: Any replies? Zero = Change offer/targets. Replies/No hires = Add testimonials. Chats/No closes = Offer $25 audit.', 'D'],
  ]},

  // ───────── WEEK 5: RAISE PRICES ─────────
  { n: 29, dateLabel: 'Mon 18 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1 (Outreach): 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2 (Client): Paid job delivery ($60-$100).', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['L', 'proposal', 60, 'H3 (Proposal): Upwork proposal #1 (Week 5). Include a $150-$250 quote for a full build.', 'DUC'],
    ['E', 'study', 60, 'H4 (Study): 1h Study (CS50/fCC) or 30m LumenWick polish.', 'D'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 30, dateLabel: 'Tue 19 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Paid job delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['L', 'proposal', 60, 'H3: Client work or proposal prep (drafting $150+ offers).', 'DUC'],
    ['E', 'study', 60, 'H4: Study or polish.', 'DU'],
    ['P', 'check', 0, 'Log touches; check replies; AUTO invoice chase.', 'UC'],
  ]},
  { n: 31, dateLabel: 'Wed 20 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Paid job delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['L', 'proposal', 60, 'H3: Upwork proposal #2 (Week 5).', 'DUC'],
    ['E', 'study', 60, 'H4: Study or polish.', 'DU'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 32, dateLabel: 'Thu 21 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Direct client work or paid delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['L', 'client', 60, 'H3: Client work or proposal prep.', 'DUC'],
    ['E', 'study', 60, 'H4: Study or polish.', 'DU'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 33, dateLabel: 'Fri 22 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Paid job delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['L', 'proposal', 60, 'H3: Upwork proposal #3 (Week 5).', 'DUC'],
    ['E', 'study', 60, 'H4: Study or polish.', 'DU'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 34, dateLabel: 'Sat 23 Jan', hoursLabel: '3h Deep Block', tasks: [
    ['L', 'deep', 120, '🔒 Deep Work: Clear all open small jobs ($25-$100) and update portfolio with proof.', 'DUC', undefined, 'Portfolio build + outreach.'],
    ['E', 'outreach', 30, 'Outreach: 3 new messages (floor) + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 30, 'Proposal: Optional proposal #4.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 35, dateLabel: 'Sun 24 Jan', hoursLabel: '20min', tasks: [
    ['P', 'ritual', 20, 'Ritual: Count the week (touches/replies/hires/received). Write two sentences. Set next week\'s channel mix.', 'C'],
  ]},

  // ───────── WEEK 6: CLOSE $150+ JOBS ─────────
  { n: 36, dateLabel: 'Mon 25 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Paid job delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['L', 'client', 60, 'H3: Client work or follow up on $150+ quotes.', 'DUC'],
    ['E', 'study', 60, 'H4: Study or polish.', 'DU'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 37, dateLabel: 'Tue 26 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Paid job delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['L', 'client', 60, 'H3: Client work or proposal prep.', 'DUC'],
    ['E', 'study', 60, 'H4: Study or polish.', 'DU'],
    ['P', 'check', 0, 'Log touches; check replies; AUTO invoice chase.', 'UC'],
  ]},
  { n: 38, dateLabel: 'Wed 27 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Paid job delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['L', 'proposal', 60, 'H3: Upwork proposal #1 (Week 6).', 'DUC'],
    ['E', 'study', 60, 'H4: Study or polish.', 'DU'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 39, dateLabel: 'Thu 28 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Paid job delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['L', 'client', 60, 'H3: Client work or proposal prep.', 'DUC'],
    ['E', 'study', 60, 'H4: Study or polish.', 'DU'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 40, dateLabel: 'Fri 29 Jan', hoursLabel: '4h', tasks: [
    ['E', 'outreach', 60, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'client', 60, '🔒 H2: Paid job delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['L', 'proposal', 60, 'H3: Upwork proposal #2 (Week 6).', 'DUC'],
    ['E', 'study', 60, 'H4: Study or polish.', 'DU'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 41, dateLabel: 'Sat 30 Jan', hoursLabel: '3h Deep Block', tasks: [
    ['L', 'deep', 120, '🔒 Deep Work: Deliver and close all open small jobs before Feb 1.', 'DUC', undefined, 'Portfolio + outreach.'],
    ['E', 'outreach', 30, 'Outreach: 3 new messages (floor) + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 30, 'Proposal: Optional proposal #3.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 42, dateLabel: 'Sun 31 Jan', hoursLabel: '20min', tasks: [
    ['P', 'checkpoint', 20, 'CHECKPOINT: Count the week. Write two sentences. Set next week\'s channel mix. Week 6 Checkpoint: Is a $150+ job in conversation? Is $100+ RECEIVED? (Check Money Log).', 'C'],
  ]},

  // ───────── WEEK 7: SEASON 2 TRANSITION ─────────
  { n: 43, dateLabel: 'Mon 1 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1 (Outreach - 30m): 3 new messages + AUTO follow-ups. Never skipped.', 'DC'],
    ['L', 'delivery', 60, '🔒 H2 (Delivery - 1h): Client delivery or proposal writing.', 'DC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 44, dateLabel: 'Tue 2 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery or proposal writing.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies; AUTO invoice chase.', 'UC'],
  ]},
  { n: 45, dateLabel: 'Wed 3 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 60, 'H2: Upwork proposal #1 (Week 7) or direct client quote.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 46, dateLabel: 'Thu 4 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery or proposal writing.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 47, dateLabel: 'Fri 5 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 60, 'H2: Upwork proposal #2 (Week 7) or direct client quote.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 48, dateLabel: 'Sat 6 Feb', hoursLabel: '3h Deep Block', tasks: [
    ['L', 'deep', 120, '🔒 Deep Work: Clear all open jobs and update portfolio.', 'DUC', undefined, 'Portfolio + outreach.'],
    ['E', 'outreach', 30, 'Outreach: 3 new messages (floor) + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 30, 'Proposal: Optional proposal #3.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 49, dateLabel: 'Sun 7 Feb', hoursLabel: '20min', tasks: [
    ['P', 'ritual', 20, 'Ritual: Count the week. Write two sentences. Set next week\'s channel mix. Ensure the 1.5h daily floor is fitting your Learn2Earn schedule.', 'C'],
  ]},

  // ───────── WEEK 8: DELIVER & CHECKPOINT ─────────
  { n: 50, dateLabel: 'Mon 8 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery or follow up on $150+ quotes.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 51, dateLabel: 'Tue 9 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies; AUTO invoice chase.', 'UC'],
  ]},
  { n: 52, dateLabel: 'Wed 10 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 60, 'H2: Upwork proposal #1 (Week 8) or direct client quote.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 53, dateLabel: 'Thu 11 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 54, dateLabel: 'Fri 12 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 60, 'H2: Upwork proposal #2 (Week 8) or direct client quote.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 55, dateLabel: 'Sat 13 Feb', hoursLabel: '3h Deep Block', tasks: [
    ['L', 'deep', 120, '🔒 Deep Work: Deliver and close all open jobs.', 'DUC', undefined, 'Portfolio + outreach.'],
    ['E', 'outreach', 30, 'Outreach: 3 new messages (floor) + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 30, 'Proposal: Optional proposal #3.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 56, dateLabel: 'Sun 14 Feb', hoursLabel: '20min', tasks: [
    ['P', 'checkpoint', 20, 'CHECKPOINT: Ritual: Count the week. Write two sentences. Set next week\'s channel mix. Week 8 Checkpoint: Is $150+ received? (Check Money Log).', 'C'],
  ]},

  // ───────── WEEK 9: LAND $150+ JOBS ─────────
  { n: 57, dateLabel: 'Mon 15 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1 (Outreach - 30m): 3 new messages + AUTO follow-ups. Never skipped.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2 (Delivery - 1h): Client delivery or follow up on $150+ quotes.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 58, dateLabel: 'Tue 16 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies; AUTO invoice chase.', 'UC'],
  ]},
  { n: 59, dateLabel: 'Wed 17 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 60, 'H2: Upwork proposal #1 (Week 9) or direct client quote.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 60, dateLabel: 'Thu 18 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 61, dateLabel: 'Fri 19 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 60, 'H2: Upwork proposal #2 (Week 9) or direct client quote.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 62, dateLabel: 'Sat 20 Feb', hoursLabel: '3h Deep Block', tasks: [
    ['L', 'deep', 120, '🔒 Deep Work: Clear all open jobs and update portfolio.', 'DUC', undefined, 'Portfolio + outreach.'],
    ['E', 'outreach', 30, 'Outreach: 3 new messages (floor) + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 30, 'Proposal: Optional proposal #3.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 63, dateLabel: 'Sun 21 Feb', hoursLabel: '20min', tasks: [
    ['P', 'ritual', 20, 'Ritual: Count the week. Write two sentences. Set next week\'s channel mix.', 'C'],
  ]},

  // ───────── WEEK 10: FIVERR DELIVERY CUTOFF ─────────
  { n: 64, dateLabel: 'Mon 22 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery (prioritize Fiverr jobs).', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 65, dateLabel: 'Tue 23 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery (prioritize Fiverr).', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies; AUTO invoice chase.', 'UC'],
  ]},
  { n: 66, dateLabel: 'Wed 24 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 60, 'H2: Upwork proposal #1 (Week 10) or direct client quote.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 67, dateLabel: 'Thu 25 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery (prioritize Fiverr).', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 68, dateLabel: 'Fri 26 Feb', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 60, 'H2: Upwork proposal #2 (Week 10) or direct client quote.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 69, dateLabel: 'Sat 27 Feb', hoursLabel: '3h Deep Block', tasks: [
    ['L', 'deep', 120, '🔒 Deep Work: Deliver ALL remaining Fiverr jobs today or tomorrow.', 'DUC', undefined, 'Portfolio + outreach.'],
    ['E', 'outreach', 30, 'Outreach: 3 new messages (floor) + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 30, 'Proposal: Optional proposal #3.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 70, dateLabel: 'Sun 28 Feb', hoursLabel: '20min', tasks: [
    ['P', 'checkpoint', 20, 'CHECKPOINT: Ritual: Count the week. Write two sentences. Set next week\'s channel mix. Week 10 Checkpoint: Are ALL Fiverr jobs delivered? (Check Money Log). If NO: "Any Fiverr job delivered after today will not clear the 14-day hold before Week 12 ends. It will not count as received money."', 'C'],
  ]},

  // ───────── WEEK 11: WRAP UP & STUDY CHECK ─────────
  { n: 71, dateLabel: 'Mon 1 Mar', hoursLabel: '1.5h', tasks: [
    ['P', 'admin', 5, 'Study-pause lift check (phone admin tick, 5m). The pause lifts today (1 Mar reached). If $500 was received earlier, it lifted then. You may resume CS50/fCC within your daily cap. (Settings: study-pause toggle, 0 min.)', 'U'],
    ['E', 'outreach', 30, 'Outreach (floor): 3 new messages + AUTO follow-ups.', 'U'],
    ['L', 'delivery', 60, '🔒 Delivery: Client delivery or follow up on quotes.', 'U', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 72, dateLabel: 'Tue 2 Mar', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies; AUTO invoice chase.', 'UC'],
  ]},
  { n: 73, dateLabel: 'Wed 3 Mar', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 60, 'H2: Upwork proposal #1 (Week 11) or direct client quote.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 74, dateLabel: 'Thu 4 Mar', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 75, dateLabel: 'Fri 5 Mar', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 60, 'H2: Upwork proposal #2 (Week 11) or direct client quote.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 76, dateLabel: 'Sat 6 Mar', hoursLabel: '3h Deep Block', tasks: [
    ['L', 'deep', 120, '🔒 Deep Work: Deliver and close all open jobs.', 'DUC', undefined, 'Portfolio + outreach.'],
    ['E', 'outreach', 30, 'Outreach: 3 new messages (floor) + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 30, 'Proposal: Optional proposal #3.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 77, dateLabel: 'Sun 7 Mar', hoursLabel: '20min', tasks: [
    ['P', 'ritual', 20, 'Ritual: Count the week. Write two sentences. Set next week\'s channel mix.', 'C'],
  ]},

  // ───────── WEEK 12: FINAL TALLY & RETROSPECTIVE ─────────
  { n: 78, dateLabel: 'Mon 8 Mar', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery or follow up on quotes.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 79, dateLabel: 'Tue 9 Mar', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies; AUTO invoice chase.', 'UC'],
  ]},
  { n: 80, dateLabel: 'Wed 10 Mar', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 60, 'H2: Upwork proposal #1 (Week 12) or direct client quote.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 81, dateLabel: 'Thu 11 Mar', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'delivery', 60, '🔒 H2: Client delivery.', 'DUC', undefined, 'Outreach + Portfolio.'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 82, dateLabel: 'Fri 12 Mar', hoursLabel: '1.5h', tasks: [
    ['E', 'outreach', 30, 'H1: 3 new messages + AUTO follow-ups.', 'DUC'],
    ['L', 'proposal', 60, 'H2: Upwork proposal #2 (Week 12) or direct client quote.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 83, dateLabel: 'Sat 13 Mar', hoursLabel: '3h Deep Block', tasks: [
    ['L', 'deep', 120, 'Deep Work: Retrospective Prep. Write the 12-week retrospective: what worked, what died, what changes for the next 90 days.', 'DU'],
    ['E', 'outreach', 30, 'Outreach: 3 new messages (floor) + AUTO follow-ups.', 'DUC'],
    ['L', 'client', 30, 'Client: Final deliveries.', 'DUC'],
    ['P', 'check', 0, 'Log touches; check replies.', 'UC'],
  ]},
  { n: 84, dateLabel: 'Sun 14 Mar', hoursLabel: '20min', tasks: [
    ['P', 'checkpoint', 20, 'CHECKPOINT: Ritual: Final counts + two sentences. Week 12 Final Tally: compute received net vs $300 (success line) and $500 (stretch). Write the retrospective. Evidence: final tally CSV and retrospective .md (sprint/06-checkpoints/).', 'C', 'sprint/06-checkpoints/2027-03-14_d84_week12-final-tally.csv + sprint/06-checkpoints/2027-03-14_d84_week12-retrospective.md'],
  ]},
];
