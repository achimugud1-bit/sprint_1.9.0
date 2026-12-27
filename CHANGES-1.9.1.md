# Sprint Command 1.9.1 (Android version code 17)

- Thiã uses one screen layout: the header and composer stay in place, and the transcript scrolls between them. The keyboard's visible height controls the mobile layout and the bottom tabs return after it closes.
- Reading older messages no longer jumps to the end as a reply finishes or the composer receives focus. Use Jump to latest when ready.
- The chat menu opens from the left with New chat, search, Pinned, Recent chats, and Chat options. It leaves the app's other bottom sheets alone.
- User bubbles hug short messages, wrap at a limited width, and show See more / See less for long messages. Only the display is shortened.
- Thiã keeps Groq. The prompt distinguishes general questions from app facts, and the app gates write tools on explicit action requests. An approval applies to one recorded operation with exact arguments and a snapshot of the affected record. Approval does not resend the draft or ask the model to reinterpret the operation. Old text-only approval cards cannot apply changes.
- Document-only sends are accepted. Retry is read-only and keeps the previous reply until a replacement arrives. Leaving Thiã stops pending responses and stale results cannot overwrite a changed conversation. Selecting a chat does not write it back to Supabase.

## Verification

- Offline: 84-day plan verification, 18 backup checks, 10 approval/prompt tests, 9 keyboard/chat-state tests, and syntax transpilation passed.
- Offline Firefox layout fixture (360px and 1280px): verified pinned header and composer during transcript scroll, short and long bubble widths, collapse/expand geometry, the left drawer, and dialog focus return. A simulated keyboard resize kept the composer inside the viewport. This was not an Android or full-app test.
- The full local install was blocked by missing cached dependencies. The original full logic suite, TypeScript project check, web build, Capacitor sync, and APK packaging still need the cloud run for this version. Live Groq and the S21 still need testing.
