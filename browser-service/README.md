# Hosted AI browser

This is the small Node service used by the web-only AI workspace. It connects a visible Hyperbrowser session to Playwright and keeps the Hyperbrowser API key off the client. The Android app does not expose this feature.

## Deploy

Deploy `browser-service/` as a single long-running Node 22+ service. Install its production dependency and run `npm start` from this directory. Use one service instance: active session handles live in process memory. The hosted browser sessions have an explicit timeout and are stopped when the user ends them or the provider session expires.

Set these service environment variables:

- `HYPERBROWSER_API_KEY`: secret API key from Hyperbrowser. Never put this in the web build or GitHub variables.
- `BROWSER_WORKSPACE_ORIGINS`: comma-separated exact HTTPS origins allowed to call the service, for example `https://sprint.example.com`.
- `BROWSER_SUPABASE_URL`: required. The official Sprint Command Supabase project URL, for example `https://<project-ref>.supabase.co`. This is public configuration, not a secret. It is the only identity provider the service accepts.
- `PORT`: optional; defaults to `8787`.

Every browser request must send an `x-supabase-project` header that matches `BROWSER_SUPABASE_URL` after normalization (scheme, host case, and a trailing slash are ignored). The check runs before any authentication request, registry call, or Hyperbrowser call:

- Missing, duplicated, or malformed `x-supabase-project` returns 401.
- A well-formed project URL that differs from `BROWSER_SUPABASE_URL` returns 403.
- If `BROWSER_SUPABASE_URL` is missing or malformed, every browser route returns 503 until it is fixed. `/health` still returns 200.

The web service then verifies each request's access token against the pinned project. Users must already be signed in to cloud sync. Only session state and the live view URL are returned to that same signed-in user. Ownership checks and registry access are unchanged.

Set `BROWSER_SUPABASE_URL` before, or in the same deploy as, the code that enforces it. Deploy order: set the service's `BROWSER_SUPABASE_URL` first, then deploy the web build.

A foreign project is rejected with HTTP 403 and the JSON field `"code": "PROJECT_NOT_SUPPORTED"`. Only that code shows the "official Project URL" explanation in the web app. Other 403 responses, such as a disallowed origin, keep their own message.

## Configure the web build

In the GitHub repository, add the Actions repository variable `VITE_BROWSER_SERVICE_URL` with the deployed service's base URL, without a trailing slash. The Android workflow already passes this variable into the Vite web build. When unset, the workspace remains available for local files but browser-session controls stay disabled.

Supabase project URL: the web app reads its project from two places. A Project URL the user saves in cloud settings (stored on the device) takes precedence. If none is saved, the build-time `VITE_SUPABASE_URL` (and `VITE_SUPABASE_ANON_KEY`) is used. Whichever applies, the effective runtime Supabase project URL must be the same origin as the service's `BROWSER_SUPABASE_URL`. Otherwise every browser request is rejected. Keep `VITE_SUPABASE_URL` equal to `BROWSER_SUPABASE_URL` for the official project, and make sure no saved cloud setting points elsewhere.

Do not put the Hyperbrowser key in the Vite variable. The browser service owns that secret.

## Use and privacy

The file shelf uses a separate IndexedDB database on the current web origin. Pictures, PDFs, and supported text documents stay on this device and are not added to Sprint Command sync, JSON backups, or the hosted browser automatically. Choose **Attach to chat** to pass a file through the existing Thiã attachment flow.

Starting a hosted browser is a deliberate user action. The live view can be watched and manually controlled. Thiã can inspect pages, navigate to public HTTP(S) addresses, click ordinary controls, and type ordinary non-sensitive text when AI control is enabled. Private-network addresses are blocked. Credentials, file uploads, form submissions, sends, purchases, deletion, and other consequential controls must be completed by the user in the live view.

File transfers are explicit: choose a file already in the local workspace, choose the visible file-input target, and confirm before sending it to the site. Browser downloads are archived by Hyperbrowser and may be saved back into the local workspace after the archive is ready. Transfers are limited to 25 MB. This moves file bytes through the app service and Hyperbrowser, so review the destination and Hyperbrowser usage before confirming. The activity panel records action type, site origin, and outcome only; it does not store typed text or file contents. Local files and site trust settings are not synced or backed up.

Hyperbrowser usage may incur charges under its current plan. Review its current pricing and session limits before configuring the service. Keep the service URL on HTTPS and restrict `BROWSER_WORKSPACE_ORIGINS` to the exact deployed web origin.


## Session ownership and cleanup (WP1)

Every hosted browser session is recorded in the Supabase
`browser_sessions` table before Playwright connects and before the session
is returned to the app. If registration fails, the service attempts to stop
only the exact newly created provider session and refuses to open it.

Registry requests use the verified user's Supabase access token and the
project anon key. The database row-level security policy restricts access to
the authenticated user's own rows. The browser service does not use a
Supabase service-role key. The verified user's Supabase access token is held in
process memory with the live session state for that session's lifetime; it is
not written to the session registry, logs, or browser-service files.

Cleanup never lists or stops provider-wide sessions. When a new session
cannot be started, the service may retry cleanup only for recorded sessions
belonging to the authenticated user. A session is marked `cleanup_failed`
when the provider does not confirm that it stopped.

The initial deployment assumes one browser-service instance. Playwright
connections remain process-local; the durable registry preserves ownership
records across restarts. Multi-instance coordination and worker recovery are
outside WP1. Apply the two WP1 migrations in order, as described under WP1 migration
instructions, before deploying the updated browser service; do not rerun the legacy schema.


## WP1 migration instructions

Do **not** rerun the complete legacy `supabase/schema.sql` file: its older
policies/publication statements are not all idempotent. Apply these two WP1
migrations, in this order, in the Supabase SQL editor:

1. `supabase/migrations/20261227_browser_sessions.sql` creates the registry table
   and its index.
2. `supabase/migrations/20261227_browser_sessions_grants_rls_hardening.sql`
   restricts the ownership policy to `authenticated`, removes table privileges
   from `anon` and `authenticated`, and re-grants only select, insert and update
   to `authenticated`.

Both files are safe to apply repeatedly. The hardening migration is already
applied to the live Sprint Command project; new environments must apply both.
A new environment that applies only the first file is missing the hardening and
must not be used.

Session ownership is checked against the Supabase registry on every browser
operation (inspect/live view, action, upload, downloads and stop), in addition
to the in-memory connection. The registry status is `stopped` for a confirmed
provider stop. Failed cleanup records (`cleanup_failed`) are retried during later session-start
attempts and can also be stopped manually by their owner. The manual stop route
accepts `active`, `stopping` and `cleanup_failed` rows. A registry outage does not block stopping a process-local session whose
in-memory owner matches the authenticated user. This fallback applies only to
stop requests; inspect, actions, live view and transfers still fail closed.
The response warns when the provider confirmed a stop but the registry row could not
be updated. This applies to stops during a registry outage, and to a browser
connection failure whose stop was confirmed but not recorded. In that case the
service keeps a process-local stop marker for the session. When the owner next sends
a stop request or a new session is started, the stale row is reconciled to `stopped`
and the marker is removed. Reconciliation never sends a second provider stop for a
marked session. If reconciliation fails, the marker is kept for the next attempt.
A successful stop with a successful registry update keeps no marker.
When a session start runs cleanup, any marker whose session the registry no longer
lists as needing cleanup (already `stopped`, or absent) is discarded without a
provider call. If a browser connection fails after the provider confirmed a stop but
the registry update failed, the error says the session was stopped and its record
will be updated later.

The marker is not durable. If the browser service restarts before reconciliation,
the row is treated as an ordinary owned record, and the next cleanup may send one
more provider stop. The provider may reject that stop, which leaves the record in
`cleanup_failed` for manual retry.


The five-second per-user start guard is reserved before profile lookup or
provider creation. A failed registration attempt therefore counts as an
attempt; a new start is delayed for five seconds from that attempt to reduce
the risk of duplicate billable sessions. Concurrent starts for the same user
are also coalesced into one in-flight start.
