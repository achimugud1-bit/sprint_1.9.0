# Sprint Command guide → THIA app: comparison and applied overrides

Branch `arena/cf12a188-sprint-1-9-0`. PR #9 stays open; nothing is merged or deployed.
Source: the "SPRINT COMMAND: THE COMPLETE 12-WEEK EXECUTION GUIDE" text supplied in chat (Days 1–84, Sections 1–9).
"Before" means the committed state `41c05bd`.

## 1. Overrides applied

| # | Decision | Where it is applied |
|---|---|---|
| Fiverr | Permanently restricted. Active Fiverr tasks replaced with Direct Outreach (Email/LinkedIn/IG) or Platform Alternative. Day 2 ID verification kept as a done historical milestone. | Day 3 gig slot; Day 64, 65, 67 client slots; Day 69 deep block. Day 70 checkpoint checks all open client jobs. Default money platform is Direct. Fiverr stays in the fee table for old rows. |
| Upwork | Paused (no Connects budget). All "Upwork proposal" slots replaced with Direct Outreach. | 26 slots (Days 8–82). Category stays `proposal`, so the Scenario A/C logic is unchanged. Connects wording removed. |
| Day 71 | 95 minutes (10 + 20 + 60 + 5). Study pause lifts 1 Mar; "keep paused until Week 12 ends" removed. | Phone log block is 5 min. |
| Referral link | Placeholder `https://shopify.pxf.io/[YOUR-REFERRAL-ID]`, plus a Settings field to paste the real link. | `SHOPIFY_REFERRAL_LINK` constant; "Shopify referral link" card in Settings; validation in `src/lib/referral.ts`. Saved on this device only. |
| Day override | Settings → "Current day override" (1–84). Plan dates are unchanged. | `activeDayNumber()` drives the week strip, selected day and AI context. Device-local. |
| Scenarios | A 2.5h, B 1.5h (default), C 4h. Season 1 is 4h. | Already in the app; Settings hint text updated. |
| Folder names | Locked to `sprint/01-admin` … `sprint/06-checkpoints`. No editing. | `resolveFolderMap()` always returns the guide paths; the Settings rename fields and Save button are removed; imported folder names are ignored. |
| Time labels | Labels now equal the block totals (Season 1 work days 4h 10m, Day 1 4h 15m, deep days 3h 10m, Season 2 work days 1h 40m, Day 71 1h 35m). No blocks changed. | All work and deep days. A test checks label = sum of blocks for every non-rest day. |
| WhatsApp | Removed from the default channels: Email, LinkedIn, Instagram, Forum, Other. Default in the outreach log is Email. | `CHANNELS`, the outreach log default, and the AI tool description. Older WhatsApp rows still show. Day 3 cold-WhatsApp wording removed (see section 3). |
| Day 2 Upwork profile | Marked done (historical). | `d02-t2`, `seedDone`, local only. |

## 2. Verification

- `npm test`: 602 tests; 527 pass, 0 fail, 75 skipped. New checks are in `scripts/test-sprint-guide-overrides.mjs`; `scripts/test-folder.mjs` now asserts the locked folder names.
- `tsc --noEmit`: 0 errors. `npm run build`: 0.
- `verify-plan`: 84 days, 2026-12-21 → 2027-03-14, checkpoints unchanged.
- Not checked: the new Settings cards in a real browser. Build and logic tests pass; visual check still needed.

## 3. Decisions taken that you should confirm

1. **Day 3 WhatsApp wording.** "Published WhatsApp numbers" was removed as a store source, and "WhatsApp/email" became "Email, LinkedIn or Instagram". This follows your ban reason, but it goes slightly beyond the literal instruction. Say if you want the original text back.
2. **Portfolio contact button** (Day 1) still says "published WhatsApp + email". It is inbound, not cold outreach, so I left it.
3. **Referral link is device-local.** It is not synced. Say if you want it to sync across devices.
4. **Scenario A and C labels are placeholders** (2.5h and 4h). Their block totals are not forced to match, as you set them as placeholders.
5. **Day 2 Upwork profile** is marked done. Its evidence slot is still there.
6. **Template 3** ("Upwork proposal skeleton") is still named that because the template text is verbatim from the appendix. It is not a task.
7. **Checkpoint text** "pause Upwork spend" (Week 6 pivot) is verbatim from the guide, so I left it.
8. **Starter walkthrough** `guideDay1.md` (fresh installs only) still has the Fiverr check.
9. **Existing folders** on your disk keep their old names. Nothing is moved or renamed.

## 4. Day-by-day table (before `41c05bd` → now)

Minutes are the sum of block minutes. "Changed" lists the task IDs edited against `41c05bd`.

| Day | Date | Type | Hours label | Minutes (before → after) | Changed in this pass |
|---|---|---|---|---|---|
| 1 | Mon 12-21 | work | 4h → 4h 15m | 255 → 255 | d01-t5 |
| 2 | Tue 12-22 | work | 4h → 4h 10m | 250 → 250 | d02-t1; d02-t2 |
| 3 | Wed 12-23 | work | 4h → 4h | 240 → 240 | d03-t1 laptop→either; d03-t2; d03-t4 |
| 4 | Thu 12-24 | work | 4h → 4h 10m | 250 → 250 | — |
| 5 | Fri 12-25 | off | off → off | 5 → 5 | — |
| 6 | Sat 12-26 | deep | 3h → 3h 10m | 190 → 190 | — |
| 7 | Sun 12-27 | checkpoint | 20min → 20min | 20 → 20 | d07-t2 |
| 8 | Mon 12-28 | work | 4h → 4h 10m | 250 → 250 | d08-t3; d08-t5 |
| 9 | Tue 12-29 | work | 4h → 4h 10m | 250 → 250 | — |
| 10 | Wed 12-30 | work | 4h → 4h 10m | 250 → 250 | d10-t3 |
| 11 | Thu 12-31 | work | 4h → 4h 10m | 250 → 250 | — |
| 12 | Fri 01-01 | off | off → off | 5 → 5 | — |
| 13 | Sat 01-02 | deep | 3h → 3h 10m | 190 → 190 | d13-t3 |
| 14 | Sun 01-03 | checkpoint | 20min → 20min | 20 → 20 | — |
| 15 | Mon 01-04 | work | 4h → 4h 10m | 250 → 250 | d15-t4 |
| 16 | Tue 01-05 | work | 4h → 4h 10m | 250 → 250 | — |
| 17 | Wed 01-06 | work | 4h → 4h 10m | 250 → 250 | d17-t3 |
| 18 | Thu 01-07 | work | 4h → 4h 10m | 250 → 250 | — |
| 19 | Fri 01-08 | work | 4h → 4h 10m | 250 → 250 | d19-t3 |
| 20 | Sat 01-09 | deep | 3h → 3h 10m | 190 → 190 | — |
| 21 | Sun 01-10 | checkpoint | 20min → 20min | 20 → 20 | — |
| 22 | Mon 01-11 | work | 4h → 4h 10m | 250 → 250 | d22-t4 |
| 23 | Tue 01-12 | work | 4h → 4h 10m | 250 → 250 | — |
| 24 | Wed 01-13 | work | 4h → 4h 10m | 250 → 250 | d24-t3 |
| 25 | Thu 01-14 | work | 4h → 4h 10m | 250 → 250 | — |
| 26 | Fri 01-15 | work | 4h → 4h 10m | 250 → 250 | d26-t3 |
| 27 | Sat 01-16 | deep | 3h → 3h 10m | 190 → 190 | — |
| 28 | Sun 01-17 | checkpoint | 20min → 20min | 20 → 20 | — |
| 29 | Mon 01-18 | work | 4h → 4h 10m | 250 → 250 | d29-t3 |
| 30 | Tue 01-19 | work | 4h → 4h 10m | 250 → 250 | — |
| 31 | Wed 01-20 | work | 4h → 4h 10m | 250 → 250 | d31-t3 |
| 32 | Thu 01-21 | work | 4h → 4h 10m | 250 → 250 | — |
| 33 | Fri 01-22 | work | 4h → 4h 10m | 250 → 250 | d33-t3 |
| 34 | Sat 01-23 | deep | 3h → 3h 10m | 190 → 190 | — |
| 35 | Sun 01-24 | review | 20min → 20min | 20 → 20 | — |
| 36 | Mon 01-25 | work | 4h → 4h 10m | 250 → 250 | — |
| 37 | Tue 01-26 | work | 4h → 4h 10m | 250 → 250 | — |
| 38 | Wed 01-27 | work | 4h → 4h 10m | 250 → 250 | d38-t3 |
| 39 | Thu 01-28 | work | 4h → 4h 10m | 250 → 250 | — |
| 40 | Fri 01-29 | work | 4h → 4h 10m | 250 → 250 | d40-t3 |
| 41 | Sat 01-30 | deep | 3h → 3h 10m | 190 → 190 | — |
| 42 | Sun 01-31 | checkpoint | 20min → 20min | 20 → 20 | — |
| 43 | Mon 02-01 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 44 | Tue 02-02 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 45 | Wed 02-03 | work | 1.5h → 1h 40m | 100 → 100 | d45-t2 |
| 46 | Thu 02-04 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 47 | Fri 02-05 | work | 1.5h → 1h 40m | 100 → 100 | d47-t2 |
| 48 | Sat 02-06 | deep | 3h → 3h 10m | 190 → 190 | — |
| 49 | Sun 02-07 | review | 20min → 20min | 20 → 20 | — |
| 50 | Mon 02-08 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 51 | Tue 02-09 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 52 | Wed 02-10 | work | 1.5h → 1h 40m | 100 → 100 | d52-t2 |
| 53 | Thu 02-11 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 54 | Fri 02-12 | work | 1.5h → 1h 40m | 100 → 100 | d54-t2 |
| 55 | Sat 02-13 | deep | 3h → 3h 10m | 190 → 190 | — |
| 56 | Sun 02-14 | checkpoint | 20min → 20min | 20 → 20 | — |
| 57 | Mon 02-15 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 58 | Tue 02-16 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 59 | Wed 02-17 | work | 1.5h → 1h 40m | 100 → 100 | d59-t2 |
| 60 | Thu 02-18 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 61 | Fri 02-19 | work | 1.5h → 1h 40m | 100 → 100 | d61-t2 |
| 62 | Sat 02-20 | deep | 3h → 3h 10m | 190 → 190 | — |
| 63 | Sun 02-21 | review | 20min → 20min | 20 → 20 | — |
| 64 | Mon 02-22 | work | 1.5h → 1h 40m | 100 → 100 | d64-t2; banner/key-date text |
| 65 | Tue 02-23 | work | 1.5h → 1h 40m | 100 → 100 | d65-t2 |
| 66 | Wed 02-24 | work | 1.5h → 1h 40m | 100 → 100 | d66-t2 |
| 67 | Thu 02-25 | work | 1.5h → 1h 40m | 100 → 100 | d67-t2 |
| 68 | Fri 02-26 | work | 1.5h → 1h 40m | 100 → 100 | d68-t2 |
| 69 | Sat 02-27 | deep | 3h → 3h 10m | 190 → 190 | d69-t1; banner/key-date text |
| 70 | Sun 02-28 | checkpoint | 20min → 20min | 20 → 20 | d70-t2; banner/key-date text |
| 71 | Mon 03-01 | work | 1.5h → 1h 35m | 100 → 95 | d71-t1; d71-t4 (10→5 min); banner/key-date text |
| 72 | Tue 03-02 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 73 | Wed 03-03 | work | 1.5h → 1h 40m | 100 → 100 | d73-t2 |
| 74 | Thu 03-04 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 75 | Fri 03-05 | work | 1.5h → 1h 40m | 100 → 100 | d75-t2 |
| 76 | Sat 03-06 | deep | 3h → 3h 10m | 190 → 190 | — |
| 77 | Sun 03-07 | review | 20min → 20min | 20 → 20 | — |
| 78 | Mon 03-08 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 79 | Tue 03-09 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 80 | Wed 03-10 | work | 1.5h → 1h 40m | 100 → 100 | d80-t2 |
| 81 | Thu 03-11 | work | 1.5h → 1h 40m | 100 → 100 | — |
| 82 | Fri 03-12 | work | 1.5h → 1h 40m | 100 → 100 | d82-t2 |
| 83 | Sat 03-13 | deep | 3h → 3h 10m | 190 → 190 | — |
| 84 | Sun 03-14 | checkpoint | 20min → 20min | 20 → 20 | — |
