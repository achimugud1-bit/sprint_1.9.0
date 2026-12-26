# Sprint Command — handoff

Current source: **1.9.4**, Android version code **20**. Includes the local 1.9.3 Groq image fix and the 30-item app audit repair. The 1.9.2 web and APK bundles were matched and the APK was signed. The user confirmed hosted folder linking in Brave with File System Access API enabled. The 1.9.4 production build and live checks are pending. If Android refuses an update, do not uninstall or disable app verification.

## Project and workflow

- Offline-first 84-day freelance sprint app. React 18, TypeScript, Vite, Tailwind 3, Dexie/IndexedDB, Capacitor 6, optional Supabase sync. Thiã is the Groq-powered assistant. There is no provider migration in 1.9.1.
- Keep the existing cream, ink, and clay theme via CSS variables. Use plain language and sentence case. Check with the user before starting a new batch of work. Report which checks passed and which still need the phone. Supply the source, changes note, and updated handoff.
- Minimize downloads to the development machine. The private GitHub workflow runs `npm ci`, `npm test`, TypeScript/Vite, a production asset check, `cap sync android`, and Gradle packaging. Pushing `build/android-1.9.0` builds 1.9.4. Download `sprint-command-1.9.4-web` for the hosted site and `sprint-command-1.9.4-unsigned` for local signing. The web artifact does not deploy itself. Redeploy to the existing site address to retain local data and the linked folder.
- Keep the release key and passwords on the local machine, outside Git and source ZIPs. Sign the unsigned APK locally using the same existing key as 1.9.0. Verify APK signature, alignment, app ID and version before delivery. Install the signed APK over the current app: **never require uninstalling**. Export a backup first.

## Code to look at

- `src/App.tsx` follows React Router for Thiã's layout and region locking. `src/lib/chatViewport.ts` and `src/lib/keyboardViewport.ts` measure visible keyboard/viewport changes. `src/index.css` styles the shell, chat bubbles, and sidebar.
- `src/screens/AiChat.tsx` handles chat requests, drafts, replies and transcript following. `src/components/ChatSidebar.tsx` is the left-hand dialog. `src/components/UserChatMessage.tsx` renders the right-hand messages.
- `src/lib/aiPrompt.ts` provides Groq instructions. `src/lib/aiTools.ts` and `src/lib/plans.ts` validate and execute one exact approved operation. Test them with `scripts/test-ai-approval.mjs`; `scripts/test-chat-viewport.mjs` covers viewport and chat guards. `docs` and the original 1.9.0 handoff may be available in the original local release folder.

## Audit repair in 1.9.4

- `CHANGES-1.9.4.md` summarizes the fixes; the full original audit is in the local `SPRINT-COMMAND-APP-AUDIT.md`. No new Supabase SQL or account reconfiguration is required.
- Backup v2 reads 1.9.2-era JSON and can carry retained evidence files and Thiã chat text. Verify restore counts, keep separately filed/cloud-only evidence copies, and keep backups private. Files already overwritten or absent from old backups cannot be reconstructed. Browser folder permissions and saved credentials do not travel in a backup.
- Check an approved action stopped just as it completes, a cut-off answer, a recent photo and a follow-up after reopening the app, ordinary PDF text, and a longer streamed reply. Confirm the sidebar keeps text-model research separate from vision and that Deep thinking works with a test account.
- On the laptop and S21, test cancel/keep-off/date change for clearance, the distinct Scenario C tasks on Day 45, a declined stale Sunday review, valid dates in both logs, and re-filing a synthetic missing file without overwriting another. Check the signed APK update and native Evidence save/share on the phone. The hosted site should keep its existing database and folder handle.

## Groq image fix introduced in 1.9.3

- Qwen accepts function tools with image inputs but not GPT-OSS's built-in `browser_search` tool. `src/lib/groq.ts` now filters tools for the selected model, and `src/screens/AiChat.tsx` tells the prompt whether browser search is available. An older image retained in the chat counts as image input too. `scripts/test-groq-tools.mjs` reproduces the previous validation error using mocked requests.
- Use a harmless test image with Web research still on to verify the fix after redeploying. On 1.9.2, turn off Web research from the chat sidebar as a temporary workaround. No new Supabase migration or folder setup is required for 1.9.3 if using the same hosted URL.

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
6. Confirm More shows 1.9.4 and that the current app data survives the update. Backups on the phone, device behavior, and live Groq are not verified by a local browser fixture.
