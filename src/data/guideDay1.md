Here's your complete Day 1 walkthrough. Follow it step by step.

---

## DAY 1 · Mon 21 Dec 2026 · 4 hours

### TASK 1 · Build the tracking sheet (60 min)

**Step 1:** Open your browser (Brave). Go to `sheets.google.com` and click the "+" button to create a new blank spreadsheet. Name it **"Sprint Command - Tracking"**.

**Step 2:** Rename the first tab at the bottom from "Sheet1" to **"Outreach"**.

**Step 3:** In row 1 of the Outreach tab, type these headers across columns A through K:

- A1: `Date`
- B1: `Channel`
- C1: `Target`
- D1: `Observation`
- E1: `Sent?`
- F1: `Reply?`
- G1: `Hired?`
- H1: `Amount`
- I1: `Received?`
- J1: `Status`
- K1: `Notes`

**Step 4:** Click the "+" next to the Outreach tab to add a second sheet. Rename it **"Money"**.

**Step 5:** In row 1 of the Money tab, type these headers:

- A1: `Job`
- B1: `Platform`
- C1: `Gross`
- D1: `Fee %`
- E1: `Net`
- F1: `Delivered`
- G1: `Received`
- H1: `Status`
- I1: `Notes`

**Step 6:** Bold row 1 on both sheets (select row 1, press Ctrl+B). Freeze row 1 (View → Freeze → 1 row) so headers stay visible when you scroll.

**Step 7:** In the Outreach sheet, type your first row as a test entry so you know it works:

- Date: `2026-12-21`
- Channel: `WhatsApp`
- Target: `Test entry`
- Observation: `Testing the sheet`
- Sent?: `Yes`
- Leave the rest blank.

**Step 8:** Bookmark this sheet in Brave (Ctrl+D). You will open it every single day for the next 84 days.

**Done.** This sheet is your boss. Every message you send, every dollar you earn — logged here.

---

### TASK 2 · Send the Learn2Earn email (60 min)

**Step 1:** Open Gmail (or whatever email you use for Learn2Earn).

**Step 2:** Click "Compose".

**Step 3:** In the "To" field, type the Learn2Earn support email address (check your previous emails from them if you don't remember it — look for anything from `@learn2earn` or similar).

**Step 4:** Subject line — copy this exactly:

> **Follow-up: Questions about outside freelance work — signing deadline 11 Jan**

**Step 5:** In the body, write this (adjust the greeting if you know their name):

> Hi Learn2Earn team,
>
> I'm currently on the Christmas break until 1 Feb and I'm preparing for the signing of the Learner Enrolment Agreement + Existing Learner Addendum (deadline 11 Jan).
>
> Before I sign, I need written clarity on three points:
>
> 1. Does freelance client work — whether paid or unpaid/free — count as an "External Commitment" under Clause 2.10 of the Learner Enrolment Agreement?
>
> 2. What is my status and attendance expectation after 1 Feb, when Season 2 of my personal plan begins?
>
> 3. Can you confirm in writing that outside freelance work is permitted, and if so, under what conditions (declaration, self-funded, etc.)?
>
> I want to sign on time and in full compliance, so a written answer before 11 Jan would be very helpful. If email is unclear, I'm happy to jump on a 10-minute call.
>
> Thank you,
>
> David Achimugu

**Step 6:** Read it once. Check for typos. Check the recipient address.

**Step 7:** Click Send.

**Step 8:** Open your "Sent" folder. Find the email you just sent. Take a screenshot of it (use Flameshot or your system screenshot tool — press PrtSc or use the screenshot app).

**Step 9:** Save the screenshot as: `sprint/01-admin/2026-12-21_d01_learn2earn-email.png`

- If the `sprint/01-admin/` folder doesn't exist yet, create it now in your home directory or wherever you keep your Shopify folder.

**Done.** This email is the gate. No client work until they answer.

---

### TASK 3 · Start the portfolio site (60 min)

**Step 1:** Open Brave. Go to `carrd.co`. Click "Sign Up" (or log in if you already have an account). Use your email.

**Step 2:** Once logged in, click "New Site". Choose "Start from Scratch" or pick a minimal blank template.

**Step 3:** Set the background to a dark color. In Carrd's settings, set the background to `#171310` (dark ink) or just pick a dark charcoal.

**Step 4:** Add a **Text** element at the top. Type:

> **David Achimugu**
>
> Shopify Developer — Store setups, theme fixes, custom apps

Make the name large (heading size), the tagline smaller (body size). Center-align both.

**Step 5:** Add an **Images** element below. Upload 2 screenshots of LumenWick (your demo storefront). If you don't have screenshots handy, go to your LumenWick store now, take 2 clean screenshots of the homepage and a product page, save them, then upload here.

**Step 6:** Add a **Text** element. Type:

> **LumenWick** — [paste your LumenWick live URL here as a clickable link]
>
> A complete demo storefront: 6 products, 2 collections, policies, SEO listings, custom Liquid sections.

**Step 7:** Add another **Images** element. Upload 3 screenshots of the HELP Issue Tracker app:

- The dashboard view
- The "create issue" form
- The issue list view

If you don't have these yet, open your Shopify dev store, navigate to the HELP app, take the screenshots now, then upload.

**Step 8:** Add a **Text** element. Type:

> **HELP Issue Tracker** — Embedded Shopify admin app (Remix/React). Manages customer issues via metaobjects and webhooks.

**Step 9:** Add a **Text** element with the heading "Recent Work". Leave the body empty for now. Add a small note underneath in lighter text: *"Testimonials coming soon."*

**Step 10:** Add a **Text** element with the heading "Services". Under it, list:

- Store audit + quick fixes — $25–50
- Theme fixes + customizations — $60–100
- Full store builds — from $150

**Step 11:** Add a **Buttons** element at the bottom. Create two buttons:

- Button 1: "WhatsApp me" → link to `https://wa.me/[your-number]` (replace with your actual number, no + or spaces, e.g. `2348012345678`)
- Button 2: "Email me" → link to `mailto:[your-email]`

**Step 12:** Click "Publish" (top right). Carrd will ask you to choose a subdomain — pick something like `davidachimugu.carrd.co` or similar.

**Step 13:** Once published, open the live URL in a new tab. Confirm everything loads. Take a screenshot of the full page.

**Step 14:** Save the screenshot as: `sprint/02-proof/2026-12-21_d01_portfolio-screenshot.png`

**Done.** Your portfolio is live. You will add testimonials to it as they come in.

---

### TASK 4 · Record the HELP app (60 min)

**Step 1:** Open your Shopify dev store where the HELP Issue Tracker is installed. Log in if needed.

**Step 2:** Open a screen recording tool. On Fedora, use:

- **SimpleScreenRecorder** (install via `sudo dnf install simplescreenrecorder` if not installed), OR
- **OBS Studio** (`sudo dnf install obs-studio`), OR
- Built-in GNOME screen recorder: press `Ctrl+Alt+Shift+R` to start/stop recording (saves to `~/Videos/`).

**Step 3:** Start recording.

**Step 4:** In Shopify admin, navigate to the HELP app. Click through these screens slowly (2–3 seconds each):

1. The dashboard/main view
2. The "Create Issue" form (click the button, show the form, don't need to submit)
3. The issue list view (show any existing issues or the empty state)

**Step 5:** Stop recording. You should have a 30–60 second video.

**Step 6:** Watch it back once. Confirm it's clear, not blurry, and shows all 3 screens.

**Step 7:** Save the video file as: `sprint/02-proof/2026-12-21_d01_help-recording.mp4`

**Step 8:** Go back to your Carrd portfolio site (Task 3). Add a link below the HELP app screenshots that says "Watch demo" and links to the video. If Carrd doesn't support direct video upload on the free tier, upload the video to a free host (like Streamable or YouTube as unlisted) and paste that link instead.

**Alternative if recording fails:** Take 3 clean screenshots instead:

- `sprint/02-proof/2026-12-21_d01_help-dashboard.png`
- `sprint/02-proof/2026-12-21_d01_help-create.png`
- `sprint/02-proof/2026-12-21_d01_help-list.png`

**Done.** Your app is documented.

---

### TASK 5 · Phone log + Fiverr check (10 min)

**Step 1:** Pick up your S21.

**Step 2:** Open Brave on the phone. Go to `fiverr.com/verification/user`. Log in if needed.

**Step 3:** Check the status. Is it:

- "Verified" → great, note the date.
- "Pending" → note the date you submitted.
- "Action required" → note what's missing (you'll handle it on Day 2).

**Step 4:** Open your tracking sheet (from Task 1) on the phone. Add a row:

- Date: `2026-12-21`
- Channel: `Admin`
- Target: `Day 1 setup`
- Observation: `Tracking sheet built, email sent, portfolio live, HELP recorded`
- Sent?: `Yes`

**Done.** Day 1 is complete.

---

## DAY 1 CHECKLIST

Before you close the laptop, confirm:

- [ ] Tracking sheet created and bookmarked
- [ ] Learn2Earn email sent (screenshot saved)
- [ ] Portfolio site live (URL working, screenshot saved)
- [ ] HELP app recorded or 3 screenshots taken (saved)
- [ ] Fiverr status checked and noted
- [ ] Tracking sheet has Day 1 row logged

If all 6 are checked, Day 1 is done. Close the laptop. Tomorrow is Day 2 — verification, Upwork profile, payout setup, and agreement clauses.

Go. 🚀
