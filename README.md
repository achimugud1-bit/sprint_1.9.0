# Sprint Command (main web site)

This repository's root is the Sprint Command web app (the 84-day sprint tracker, PWA).

The THIA app (the assistant, browser service, Android build and Repair Register) now lives in **`thia/`**, with its full history. Run THIA from that folder: `cd thia && npm ci && npm test`.

---

# Sprint Command

Day-by-day execution tracker for the 84-day Shopify freelance sprint (21 Dec 2026 – 14 Mar 2027).
Built from the "Sprint Command: The Complete 12-Week Execution Guide". Dark theme, offline-first PWA, Android via Capacitor.

## Run locally

```bash
npm install
npm run dev          # http://localhost:5173
npm test             # data integrity and logic tests
npm run build        # type-check + production build (dist/)
npm run preview      # serve dist/ for a PWA install check
```

## Build the Android APK

The Android project is in `android/` (generated with `npx cap add android`).

1. Install JDK 17 and Android Studio (or the Android SDK command-line tools).
2. `npm run cap:sync` (builds `dist/` and copies it into the Android project).
3. Open `android/` in Android Studio and run **Build → Build APK(s)**, or run `cd android && ./gradlew assembleDebug`.
4. Debug APK: `android/app/build/outputs/apk/debug/app-debug.apk`.

The application ID is `com.davidachimugu.sprintcommandplanner`. It is deliberately different from the existing THIA Android project (`com.davidachimugu.sprintcommand`).

## Where the data comes from

- `src/data/daysData.ts` is the transcription of all 84 days, in guide order. Each row is
  `[device, category, minutes, title, derivedFields, evidencePath?, fallback?]`.
- `derivedFields` marks values the guide did not state, derived under the agreed rules:
  `D` device tag, `U` duration, `C` category, `V` evidence file name.
  Derived values appear in the app with a "derived" badge and a tooltip.
- `src/lib/schedule.ts` builds the days: phases, seasons, weeks, banners, key dates and the one added Day 22 reminder (`source: 'added'`).

## Rules implemented

- **Phases:** 0 Foundation (Days 1–7), 1 Proof (8–28), 2 Raise/Transition (29–56), 3 Final Push (57–84).
- **Task order:** the guide's order is kept in the data. The Today screen displays Laptop, then Either, then Phone (stable sort).
- **Locked tasks:** show the guide's fallback until Settings → *Learn2Earn Clearance Granted* is on.
- **Learn2Earn declaration:** the 14-day clock starts at the first completed locked (client) task with clearance on. It is not tied to publishing the Fiverr gig. The declaration evidence is saved to `sprint/01-admin/`.
- **AUTO follow-ups:** a sent touch with no reply, exactly 3 or 7 days old. The one-tap action writes a follow-up log entry.
- **AUTO invoice chase:** money marked delivered, not received, and at least 3 days old.
- **Study pause:** lifts on 1 Mar 2027, or earlier once $500 is received, or by manual toggle.
- **Evidence:** uploads are saved under the exact guide file name. A wrong file type is rejected. The app records success only after the file is stored.
- **Goals:** $300 success line and $500 stretch, counted from money marked *received* only.

## Storage and privacy

- App state (completions, settings, logs) lives in `localStorage`. Evidence files live in IndexedDB. Both work offline.
- No accounts, no server, no network calls. Nothing leaves the device.
- Browsers and the Android WebView cannot write into an arbitrary folder. Files are kept on the device under their exact names, and **Download** saves a copy with that name. The folder label in Settings is a reference for where to put the downloads.

## Known limits

- **Scenario A and C:** the guide defines only Scenario B (1.5h/day in Season 2, the default). A shows 2.5h and C shows 4h in Season 2 as hardcoded placeholders. Task minutes are not rescaled.
- **Day 71 total:** the agreed split (5m admin + 30m outreach + 60m delivery) totals 95 minutes against a 90-minute day. Accepted as written.
- **Saturday budget:** the Deep Block days are split 120 / 30 / 30 minutes (180 total). Accepted.
- **Device tags:** only the guide's "Phone:" lines and "from laptop" / "from phone" wording are stated. All other device tags are derived.
- **Icons:** the PWA uses a single SVG icon. Add PNG icons (192 and 512 px) before publishing to an app store.
