# Sprint Command — handoff

Current source: **1.9.1**, Android version code **17**. Last confirmed on the Galaxy S21: **1.9.0**, version code 16. Version 1.9.1 is not yet built or tested on the phone.

## Project and workflow

- Offline-first 84-day freelance sprint app. React 18, TypeScript, Vite, Tailwind 3, Dexie/IndexedDB, Capacitor 6, optional Supabase sync. Thiã is the Groq-powered assistant. There is no provider migration in 1.9.1.
- Keep the existing cream, ink, and clay theme via CSS variables. Use plain language and sentence case. Check with the user before starting a new batch of work. Report which checks passed and which still need the phone. Supply the source, changes note, and updated handoff.
- Minimize downloads to the development machine. Use the private GitHub workflow to run `npm ci`, `npm test`, the type check/web build, `cap sync android`, and Gradle packaging. Pushing the existing `build/android-1.9.0` branch still triggers the workflow; that branch now builds 1.9.1. Download only `sprint-command-1.9.1-unsigned`.
- Keep the release key and passwords on the local machine, outside Git and source ZIPs. Sign the unsigned APK locally using the same existing key as 1.9.0. Verify APK signature, alignment, app ID and version before delivery. Install the signed APK over the current app: **never require uninstalling**. Export a backup first.

## Code to look at

- `src/App.tsx` follows React Router for Thiã's layout and region locking. `src/lib/chatViewport.ts` and `src/lib/keyboardViewport.ts` measure visible keyboard/viewport changes. `src/index.css` styles the shell, chat bubbles, and sidebar.
- `src/screens/AiChat.tsx` handles chat requests, drafts, replies and transcript following. `src/components/ChatSidebar.tsx` is the left-hand dialog. `src/components/UserChatMessage.tsx` renders the right-hand messages.
- `src/lib/aiPrompt.ts` provides Groq instructions. `src/lib/aiTools.ts` and `src/lib/plans.ts` validate and execute one exact approved operation. Test them with `scripts/test-ai-approval.mjs`; `scripts/test-chat-viewport.mjs` covers viewport and chat guards. `docs` and the original 1.9.0 handoff may be available in the original local release folder.

## S21 checks for 1.9.1

1. Open Thiã from Today; open a long chat. Swipe messages and verify the header and composer stay in place. Go back to Today; confirm it scrolls normally.
2. Open and dismiss the Samsung keyboard with Back. The composer should stay above the keyboard, and the bottom tabs should return without tapping elsewhere.
3. Swipe up during a streamed reply. The chat should not jump at the end or when the composer is focused; Jump to latest should work.
4. Open the new left drawer. Test New chat, search, pin, rename, delete confirmation, and closing the drawer. Send `Hi` and a long message including an unbroken line; check the wrap and See more / See less. Send a harmless PDF by itself.
5. With a disposable record, check that Cancel leaves it unchanged and Approve changes only that record, preserving draft text and files. Test Regenerate, a failed retry, and leaving Thiã during a slow reply.
6. Confirm Settings shows 1.9.1 and that the current app data survives the update. Backups, phone behavior, and live Groq are not verified by the local browser fixture.
