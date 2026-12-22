# Sprint Command — handoff

Current source: **1.9.2**, Android version code **18**. Last confirmed installed on the Galaxy S21: **1.9.0**, version code 16. The 1.9.1 APK passed the local signature, phone-copy, and matching-certificate checks, but Android's app verifier rejected the attempted update. Do not uninstall or disable app verification. The 1.9.2 builds and live cloud/device tests are pending.

## Project and workflow

- Offline-first 84-day freelance sprint app. React 18, TypeScript, Vite, Tailwind 3, Dexie/IndexedDB, Capacitor 6, optional Supabase sync. Thiã is the Groq-powered assistant. There is no provider migration in 1.9.1.
- Keep the existing cream, ink, and clay theme via CSS variables. Use plain language and sentence case. Check with the user before starting a new batch of work. Report which checks passed and which still need the phone. Supply the source, changes note, and updated handoff.
- Minimize downloads to the development machine. The private GitHub workflow runs `npm ci`, `npm test`, the type check/web build, `cap sync android`, and Gradle packaging. Pushing `build/android-1.9.0` now builds 1.9.2. Download `sprint-command-1.9.2-web` for the laptop and `sprint-command-1.9.2-unsigned` for local signing. The web artifact does not deploy itself.
- Keep the release key and passwords on the local machine, outside Git and source ZIPs. Sign the unsigned APK locally using the same existing key as 1.9.0. Verify APK signature, alignment, app ID and version before delivery. Install the signed APK over the current app: **never require uninstalling**. Export a backup first.

## Code to look at

- `src/App.tsx` follows React Router for Thiã's layout and region locking. `src/lib/chatViewport.ts` and `src/lib/keyboardViewport.ts` measure visible keyboard/viewport changes. `src/index.css` styles the shell, chat bubbles, and sidebar.
- `src/screens/AiChat.tsx` handles chat requests, drafts, replies and transcript following. `src/components/ChatSidebar.tsx` is the left-hand dialog. `src/components/UserChatMessage.tsx` renders the right-hand messages.
- `src/lib/aiPrompt.ts` provides Groq instructions. `src/lib/aiTools.ts` and `src/lib/plans.ts` validate and execute one exact approved operation. Test them with `scripts/test-ai-approval.mjs`; `scripts/test-chat-viewport.mjs` covers viewport and chat guards. `docs` and the original 1.9.0 handoff may be available in the original local release folder.

## Sync and folder filing in 1.9.2

- `SYNC-SETUP.md` covers Supabase setup, restoring same-account sign-in, using the web artifact on localhost, linking `~/Documents/sprint`, and a one-file end-to-end check. Run `supabase/sync-1.9.2.sql` on the user's project before the new app syncs (base `schema.sql` first only on a new project).
- `src/lib/supabase.ts` verifies sessions and binds local data to its owning project/account. `src/lib/sync.ts` runs the single-flight offline outbox, uploads evidence to private storage, and reconciles records. `src/lib/fileQueue.ts` and `folder.ts` handle local saves, per-destination markers, permission, and safe name conflicts. The browser folder handle and custom names do not sync to the phone.
- A user must grant the browser folder access. Auto-filing only runs while the web app is open and opted in. Files already saved to disk are not moved on rename. Unsupported browsers can download copies.
- No real project, credentials, or evidence was used in offline tests. Do not mark live sync or phone install as verified until the user runs the checklist.

## Thiã checks inherited from 1.9.1

1. Open Thiã from Today; open a long chat. Swipe messages and verify the header and composer stay in place. Go back to Today; confirm it scrolls normally.
2. Open and dismiss the Samsung keyboard with Back. The composer should stay above the keyboard, and the bottom tabs should return without tapping elsewhere.
3. Swipe up during a streamed reply. The chat should not jump at the end or when the composer is focused; Jump to latest should work.
4. Open the new left drawer. Test New chat, search, pin, rename, delete confirmation, and closing the drawer. Send `Hi` and a long message including an unbroken line; check the wrap and See more / See less. Send a harmless PDF by itself.
5. With a disposable record, check that Cancel leaves it unchanged and Approve changes only that record, preserving draft text and files. Test Regenerate, a failed retry, and leaving Thiã during a slow reply.
6. Confirm Settings shows 1.9.2 and that the current app data survives the update. Backups, phone behavior, and live Groq are not verified by the local browser fixture.
