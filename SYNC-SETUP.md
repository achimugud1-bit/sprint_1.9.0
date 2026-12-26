# Set up phone-to-laptop sync

## 1. Prepare the Supabase project once

- **Existing Sprint Command project:** use its existing account and back up your data before running `supabase/sync-1.9.2.sql` in the project's SQL Editor. The migration changes the evidence primary key to allow the app's slot IDs, adds cloud deletion tracking, and keeps the evidence bucket private. Do not run the old base schema a second time.
- **Brand-new Supabase project:** run `supabase/schema.sql` once, then run `supabase/sync-1.9.2.sql`. In the dashboard, add your account under Authentication → Users, or use the app's Create account form if the project allows it. Complete email confirmation if required.
- Find the **Project URL** and the **publishable key** (or the older **anon** key). Do not paste a service-role key, an `sb_secret_` key, or your password into chat or into Git. Enter the password only in the app's sign-in form.

## 2. Connect both copies of Sprint Command

1. Use the **1.9.4 web build** and the **signed 1.9.4 APK**. The 1.9.2 SQL migration is still the current one. Update rather than uninstalling. Export a backup first and keep separate copies of important evidence. If Android blocks the app during verification, keep the existing version and do not disable the verifier.
2. On both devices go to **More → Cloud sync**, enter the same Project URL and public key, then sign in with the same email and password. Use **Sync now** to check the status. Signing in is different from successfully syncing: errors and pending changes appear on the Cloud sync card. A local copy previously linked to another account is not silently cleared or sent to the new account.
3. To use the web build without publishing it, unpack the `sprint-command-1.9.4-web` artifact into a separate folder, with `index.html` at that folder's root. From that folder run `python3 -m http.server 4173 --bind 127.0.0.1`, then open `http://localhost:4173` in Brave on the same laptop. Keep the same URL for future use so browser data, folder permissions, and sign-in stay associated with it. If you already host the app, update it at the existing HTTPS origin instead.

## 3. Set the laptop folder

1. Open the web app in Brave or Chrome. In **Settings → Folder structure → Link folder**, choose **`~/Documents/sprint`** itself, not `Documents` or one of the numbered folders. Confirm write permission. If Brave disables the picker, turn on **File System Access API** at `brave://flags/#file-system-access-api` and relaunch; the site still needs your permission. The six default directories are `01-admin`, `02-proof`, `03-outreach`, `04-money`, `05-learn`, and `06-checkpoints`.
2. Use **Evidence → File pending** for an on-demand write, or switch on **Settings → Folder structure → Automatic filing** to file new arrivals in the linked folder while the site is open and write permission is granted. The phone uploads to the private bucket; the browser saves the laptop copy. Downloads are available when the browser cannot write directly.
3. Use **Save names** later to change where future files go. Normally a filename looks like `sprint/02-proof/2026-12-22_d02_example.pdf`. The app leaves already filed copies alone. Resolve any reported name conflict before trying again.

## First end-to-end check

With the phone offline, attach one small, non-sensitive sample to an evidence slot. Make one sample task check or outreach edit. Reconnect the phone and use **Sync now**. In the web app, use **Sync now** if needed, then **File pending** if automatic filing is off. Check that the data and the file arrive in the expected subfolder, verify there is no `sprint/sprint` directory, and try the same action again to confirm it does not duplicate or overwrite the existing file. No live account or real file was used to test this procedure here.
