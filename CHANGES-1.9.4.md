# Sprint Command 1.9.4 (Android version code 20)

This update addresses the full app audit and includes the 1.9.3 Groq image compatibility fix. It uses the existing Supabase schema and signing key. No reinstall, new Supabase migration, or new folder link is required on the same hosted address.

## Backups, evidence, and sync

- The new backup format includes retained evidence files and Thiã chat text. It still reads older JSON backups and reports items it cannot restore. It does not export saved credentials, device folder links, or chat image attachments. Old backups cannot recover file bytes they never contained.
- Occupied evidence slots are protected against silent replacement. Evidence filing rechecks existing disk copies, and Android evidence exports use native save/share instead of a browser blob download.
- Authenticated sync requests no longer use the obsolete web service worker REST cache. The update removes only that old cache, not local sprint data. A metadata-only restore can still recover a matching file from Supabase without queuing an empty upload.
- The app reports both the limits of a backup and automatic-backup failures. Automatic backups also consider guide and chat work, not just streak records.

## Sprint, money, and guides

- Coach clearance buttons and both checkpoint branches behave according to their labels and dates. Scenario C has distinct synthetic task IDs and keeps original tasks’ evidence identities.
- Outreach and money date rules are enforced before saving and queueing, including when Thiã writes a record. A weekly review cannot silently overwrite a newer revision from another device.
- Guides map numbered headings to task cards and preserve code blocks. PDF text extraction bundles a matching worker in the production web app.

## Thiã, web, and Android

- Exact approval handling, visible receipts after Stop, interrupted-stream handling, and model-sized attachment context improve chat reliability. Thiã keeps web research available for text-only GPT-OSS requests and sends supported tools only when using Qwen for images.
- **Deep thinking** increases GPT-OSS reasoning effort on request. Reply display is slower without delaying Groq requests; **Show full reply** skips the animation. Native microphone starts are invalidated when the chat is left or the interaction has already ended.
- Form sheets support keyboard focus and dismissal, compact tasks have separate keyboard controls, and the PWA installation prompt is captured at startup. Android smoke tests use the real app ID and check the bundled entrypoint. The build script verifies its output and says whether the APK is unsigned.

## Deploy and verify

Push the build branch to generate `sprint-command-1.9.4-web` and `sprint-command-1.9.4-unsigned`. Redeploy the web build at the existing address and sign the APK locally before installing over the current app. Run the handoff checklist with disposable records and a small sample file before relying on backup, sync, or assistant tools for important work. The production build and live device/service tests are still pending.
