# Sprint Command guide → THIA app: comparison and applied overrides

Branch `arena/cf12a188-sprint-1-9-0` (PR #9 stays open; nothing merged or deployed).
Source: the "SPRINT COMMAND: THE COMPLETE 12-WEEK EXECUTION GUIDE" text supplied in chat (Days 1–84, Sections 1–9).

## 1. Overrides applied in this pass

| # | Your decision | Where it is applied |
|---|---|---|
| 1 | Fiverr permanently restricted. Remove active Fiverr tasks. Replace blocks with Direct Outreach (Email/LinkedIn/IG) or Platform Alternative. Keep Day 2 ID verification as a done historical milestone. | Day 3 gig slot → outreach slot. Day 64, 65, 67 client slots and Day 69 deep block → outreach slots (gate removed, since outreach is not clearance-gated). Day 70 checkpoint now checks all open client jobs. Day 2 ID verification is seeded as done (`seedDone`, local only). Default money platform is Direct. Fiverr stays in the fee table so old rows still calculate. |
| 2 | Upwork paused. Replace every "Upwork proposal" slot with Direct Outreach (Email/LinkedIn/IG) or Platform Alternative. | 26 slots (Days 8–82). The category stays `proposal` so the Scenario A/C logic is unchanged. Day 13 optional slot relabelled. Connects wording removed from Day 8 and 13. |
| 3 | Day 71 = 95 minutes (10 + 20 + 60 + 5). | Phone log block set to 5 min. Day 71 total = 95 min, checked by a test. The guide does not name a 5-minute block, so I attached it to the phone log. |
| 4 | Shopify referral link placeholder `https://shopify.pxf.io/[YOUR-REFERRAL-ID]`. | `SHOPIFY_REFERRAL_LINK` in `planConstants.ts`. **Not yet shown in any message or Settings field** (see open items). |
| 5 | Keep original plan dates; add a "Current Day Override" in Settings (e.g. Day 11). | Settings → "Current day override" (1–84, Set / Clear). `activeDayNumber()` drives the week strip, the selected day, and the AI context. Plan dates never move. The override is device-local and not synced. Invalid or failed saves show a message and change nothing. |
| 6 | Season 1 = 4h. Season 2: A 2.5h, B 1.5h (default), C 4h. | Already in the app (`SCENARIO_HOURS`, default `B`). Settings hint text updated to match. |
| 7 | Folder names from the guide are the canonical save paths. | Already the defaults: `sprint/01-admin` … `sprint/06-checkpoints`. The Settings rename fields still exist (see open items). |
| — | Day 71 study pause: lifts on 1 Mar; "keep paused until Week 12 ends" removed. | Day 71 title, detail, and banner. |

## 2. Verification (thia/, at this commit)

- `npm test`: 597 tests, 522 pass, 0 fail, 75 skipped. This includes the existing 589 and 8 new checks in `scripts/test-sprint-guide-overrides.mjs`. One existing assertion was changed on purpose: the Day 70 check now covers all client jobs, not only Fiverr rows (`scripts/test-sprint-audit.mjs`).
- `tsc --noEmit`: 0 errors. `npm run build`: 0.
- `verify-plan`: 84 days, dates 2026-12-21 → 2027-03-14, checkpoints unchanged.

## 3. Open items (not changed; need your decision)

1. **Minutes versus hour labels.** 68 of 84 days total more minutes than their label:
   - 27 Season 1 work days total 250–255 min against "4h" (240).
   - 29 Season 2 work days total 100 min against "1.5h" (90). Day 71 is 95 min as you set.
   - 12 deep days total 190 min against "3h" (180).
   The extra time comes from the phone log and follow-up blocks. Should the labels change, or the blocks?
2. **WhatsApp is still a channel.** The channel list and the default in the outreach log are still WhatsApp. The guide's own channels are Email, LinkedIn and Instagram. Day 3 still lists "published WhatsApp numbers" as a store source. Should WhatsApp be removed or moved to the end?
3. **Referral link is not used yet.** It is a constant only. Rule 11 says it belongs in every message, and you said you will set it in Settings later. Tell me when to add that field.
4. **Folder renaming.** The Settings rename fields still let you change `sprint/01-admin` and the rest. Should they be locked to the guide paths?
5. **Device tags.** Your default mapping (admin/build/proposal/client → laptop; outreach/study → either; log/check/reply/review → phone) was applied only to the slots changed in this pass. Existing tags were not re-derived. Changed slots are listed in the table below.
6. **Day 2 Upwork profile (task d02-t2)** is still an active Upwork task. It is not a proposal slot, so I left it. Should it be marked done or removed?
7. **Starter walkthrough.** `guideDay1.md` (the Day 1 starter guide for fresh installs) still has the Fiverr check. Existing installs are unaffected.
8. **Template 3** is named "Upwork proposal skeleton". The template text is verbatim from the plan appendix, so I left it unchanged.
9. **Fiverr history.** Existing Fiverr money rows keep their platform and fee. Fiverr still appears in the fee list for that reason.

## 4. Day-by-day table

Minutes are the sum of task minutes. "Changed in this pass" lists the task IDs edited in this pass.

| Day | Date | Type | Hours label | Minutes (before → after) | Changed in this pass |
|---|---|---|---|---|---|
| 1 | Mon 12-21 | work | 4h → 4h | 255 → 255 | d01-t5 |
| 2 | Tue 12-22 | work | 4h → 4h | 250 → 250 | d02-t1 |
| 3 | Wed 12-23 | work | 4h → 4h | 240 → 240 | d03-t1 laptop→either |
| 4 | Thu 12-24 | work | 4h → 4h | 250 → 250 | — |
| 5 | Fri 12-25 | off | off → off | 5 → 5 | — |
| 6 | Sat 12-26 | deep | 3h → 3h | 190 → 190 | — |
| 7 | Sun 12-27 | checkpoint | 20min → 20min | 20 → 20 | d07-t2 |
| 8 | Mon 12-28 | work | 4h → 4h | 250 → 250 | d08-t3; d08-t5 |
| 9 | Tue 12-29 | work | 4h → 4h | 250 → 250 | — |
| 10 | Wed 12-30 | work | 4h → 4h | 250 → 250 | d10-t3 |
| 11 | Thu 12-31 | work | 4h → 4h | 250 → 250 | — |
| 12 | Fri 01-01 | off | off → off | 5 → 5 | — |
| 13 | Sat 01-02 | deep | 3h → 3h | 190 → 190 | d13-t3 |
| 14 | Sun 01-03 | checkpoint | 20min → 20min | 20 → 20 | — |
| 15 | Mon 01-04 | work | 4h → 4h | 250 → 250 | d15-t4 |
| 16 | Tue 01-05 | work | 4h → 4h | 250 → 250 | — |
| 17 | Wed 01-06 | work | 4h → 4h | 250 → 250 | d17-t3 |
| 18 | Thu 01-07 | work | 4h → 4h | 250 → 250 | — |
| 19 | Fri 01-08 | work | 4h → 4h | 250 → 250 | d19-t3 |
| 20 | Sat 01-09 | deep | 3h → 3h | 190 → 190 | — |
| 21 | Sun 01-10 | checkpoint | 20min → 20min | 20 → 20 | — |
| 22 | Mon 01-11 | work | 4h → 4h | 250 → 250 | d22-t4 |
| 23 | Tue 01-12 | work | 4h → 4h | 250 → 250 | — |
| 24 | Wed 01-13 | work | 4h → 4h | 250 → 250 | d24-t3 |
| 25 | Thu 01-14 | work | 4h → 4h | 250 → 250 | — |
| 26 | Fri 01-15 | work | 4h → 4h | 250 → 250 | d26-t3 |
| 27 | Sat 01-16 | deep | 3h → 3h | 190 → 190 | — |
| 28 | Sun 01-17 | checkpoint | 20min → 20min | 20 → 20 | — |
| 29 | Mon 01-18 | work | 4h → 4h | 250 → 250 | d29-t3 |
| 30 | Tue 01-19 | work | 4h → 4h | 250 → 250 | — |
| 31 | Wed 01-20 | work | 4h → 4h | 250 → 250 | d31-t3 |
| 32 | Thu 01-21 | work | 4h → 4h | 250 → 250 | — |
| 33 | Fri 01-22 | work | 4h → 4h | 250 → 250 | d33-t3 |
| 34 | Sat 01-23 | deep | 3h → 3h | 190 → 190 | — |
| 35 | Sun 01-24 | review | 20min → 20min | 20 → 20 | — |
| 36 | Mon 01-25 | work | 4h → 4h | 250 → 250 | — |
| 37 | Tue 01-26 | work | 4h → 4h | 250 → 250 | — |
| 38 | Wed 01-27 | work | 4h → 4h | 250 → 250 | d38-t3 |
| 39 | Thu 01-28 | work | 4h → 4h | 250 → 250 | — |
| 40 | Fri 01-29 | work | 4h → 4h | 250 → 250 | d40-t3 |
| 41 | Sat 01-30 | deep | 3h → 3h | 190 → 190 | — |
| 42 | Sun 01-31 | checkpoint | 20min → 20min | 20 → 20 | — |
| 43 | Mon 02-01 | work | 1.5h → 1.5h | 100 → 100 | — |
| 44 | Tue 02-02 | work | 1.5h → 1.5h | 100 → 100 | — |
| 45 | Wed 02-03 | work | 1.5h → 1.5h | 100 → 100 | d45-t2 |
| 46 | Thu 02-04 | work | 1.5h → 1.5h | 100 → 100 | — |
| 47 | Fri 02-05 | work | 1.5h → 1.5h | 100 → 100 | d47-t2 |
| 48 | Sat 02-06 | deep | 3h → 3h | 190 → 190 | — |
| 49 | Sun 02-07 | review | 20min → 20min | 20 → 20 | — |
| 50 | Mon 02-08 | work | 1.5h → 1.5h | 100 → 100 | — |
| 51 | Tue 02-09 | work | 1.5h → 1.5h | 100 → 100 | — |
| 52 | Wed 02-10 | work | 1.5h → 1.5h | 100 → 100 | d52-t2 |
| 53 | Thu 02-11 | work | 1.5h → 1.5h | 100 → 100 | — |
| 54 | Fri 02-12 | work | 1.5h → 1.5h | 100 → 100 | d54-t2 |
| 55 | Sat 02-13 | deep | 3h → 3h | 190 → 190 | — |
| 56 | Sun 02-14 | checkpoint | 20min → 20min | 20 → 20 | — |
| 57 | Mon 02-15 | work | 1.5h → 1.5h | 100 → 100 | — |
| 58 | Tue 02-16 | work | 1.5h → 1.5h | 100 → 100 | — |
| 59 | Wed 02-17 | work | 1.5h → 1.5h | 100 → 100 | d59-t2 |
| 60 | Thu 02-18 | work | 1.5h → 1.5h | 100 → 100 | — |
| 61 | Fri 02-19 | work | 1.5h → 1.5h | 100 → 100 | d61-t2 |
| 62 | Sat 02-20 | deep | 3h → 3h | 190 → 190 | — |
| 63 | Sun 02-21 | review | 20min → 20min | 20 → 20 | — |
| 64 | Mon 02-22 | work | 1.5h → 1.5h | 100 → 100 | d64-t2; banner/key-date text |
| 65 | Tue 02-23 | work | 1.5h → 1.5h | 100 → 100 | d65-t2 |
| 66 | Wed 02-24 | work | 1.5h → 1.5h | 100 → 100 | d66-t2 |
| 67 | Thu 02-25 | work | 1.5h → 1.5h | 100 → 100 | d67-t2 |
| 68 | Fri 02-26 | work | 1.5h → 1.5h | 100 → 100 | d68-t2 |
| 69 | Sat 02-27 | deep | 3h → 3h | 190 → 190 | d69-t1; banner/key-date text |
| 70 | Sun 02-28 | checkpoint | 20min → 20min | 20 → 20 | d70-t2; banner/key-date text |
| 71 | Mon 03-01 | work | 1.5h → 95 min | 100 → 95 | d71-t1; d71-t4 (10→5 min); banner/key-date text |
| 72 | Tue 03-02 | work | 1.5h → 1.5h | 100 → 100 | — |
| 73 | Wed 03-03 | work | 1.5h → 1.5h | 100 → 100 | d73-t2 |
| 74 | Thu 03-04 | work | 1.5h → 1.5h | 100 → 100 | — |
| 75 | Fri 03-05 | work | 1.5h → 1.5h | 100 → 100 | d75-t2 |
| 76 | Sat 03-06 | deep | 3h → 3h | 190 → 190 | — |
| 77 | Sun 03-07 | review | 20min → 20min | 20 → 20 | — |
| 78 | Mon 03-08 | work | 1.5h → 1.5h | 100 → 100 | — |
| 79 | Tue 03-09 | work | 1.5h → 1.5h | 100 → 100 | — |
| 80 | Wed 03-10 | work | 1.5h → 1.5h | 100 → 100 | d80-t2 |
| 81 | Thu 03-11 | work | 1.5h → 1.5h | 100 → 100 | — |
| 82 | Fri 03-12 | work | 1.5h → 1.5h | 100 → 100 | d82-t2 |
| 83 | Sat 03-13 | deep | 3h → 3h | 190 → 190 | — |
| 84 | Sun 03-14 | checkpoint | 20min → 20min | 20 → 20 | — |
