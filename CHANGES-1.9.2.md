# Sprint Command 1.9.2 (Android version code 18)

- Cloud sync now reads the actual offline queue, waits for verified sign-in, and shows pending changes, errors, and the most recent successful sync in the current session. Changing projects or accounts does not clear or upload another account's local data.
- Evidence is saved locally before upload. A failed upload or incomplete metadata sync can retry; laptop folder access is not required to save an attachment. Edits use the last saved revision, and deletions can reach the other signed-in device without deleting its already filed disk copies.
- Choose the laptop's `sprint` folder once. The app uses it as the root, creates the six named subfolders, and writes filenames as `{YYYY-MM-DD}_dNN_slug.ext` using the actual file type. There is no second nested `sprint` folder. Rename the mapping for future files, not files already saved. A different file at the same destination is reported as a conflict rather than intentionally replaced.
- Manual **File pending** still works. On supported desktop browsers, **Automatic filing** is an opt-in on the linked folder. It needs the web app open and folder permission granted. Other browsers can download the file with the correct name.
- Adds a Supabase migration for shared evidence, chat records, and conflict handling. The GitHub workflow now produces a separate web build as well as the unsigned APK.

## Testing

Passed locally without internet: 19 new mocked account/sync/folder tests, 37 backup/approval/keyboard/chat-state checks, the plan check, and source syntax transpilation. The complete type check, production builds, SQL execution on a live project, and the real phone-to-laptop flow are still pending.
