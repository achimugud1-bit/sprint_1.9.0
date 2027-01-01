# Hosted AI browser

This is the small Node service used by the web-only AI workspace. It connects a visible Hyperbrowser session to Playwright and keeps the Hyperbrowser API key off the client. The Android app does not expose this feature.

## Deploy

Deploy `browser-service/` as a single long-running Node 22+ service. Install its production dependency and run `npm start` from this directory. Use one service instance: active session handles and pending approval tokens live in process memory, so a second instance cannot see them. A request for a session or token that another instance holds fails closed. The hosted browser sessions have an explicit timeout and are stopped when the user ends them or the provider session expires. Ending a session revokes its pending approvals.

Set these service environment variables:

- `HYPERBROWSER_API_KEY`: secret API key from Hyperbrowser. Never put this in the web build or GitHub variables.
- `TAVILY_API_KEY`: secret API key for the web research provider (Tavily). Optional: without it, research reports as not set up and the browser keeps working. Never put this in the web build or GitHub variables.
- `BROWSER_WORKSPACE_ORIGINS`: comma-separated exact HTTPS origins allowed to call the service, for example `https://sprint.example.com`.
- `PORT`: optional; defaults to `8787`.

The web service verifies each request's access token against the Supabase project configured in Sprint Command. Users must already be signed in to cloud sync. Only session state and the live view URL are returned to that same signed-in user.

## Configure the web build

In the GitHub repository, add the Actions repository variable `VITE_BROWSER_SERVICE_URL` with the deployed service's base URL, without a trailing slash. The Android workflow already passes this variable into the Vite web build. When unset, the workspace remains available for local files but browser-session controls stay disabled.

Do not put the Hyperbrowser key in the Vite variable. The browser service owns that secret.

## Use and privacy

The file shelf uses a separate IndexedDB database on the current web origin. Pictures, PDFs, and supported text documents stay on this device and are not added to Sprint Command sync, JSON backups, or the hosted browser automatically. Choose **Attach to chat** to pass a file through the existing Thiã attachment flow.

Starting a hosted browser is a deliberate user action. The live view can be watched and manually controlled. Thiã can inspect pages, navigate to public HTTP(S) addresses, click ordinary controls, and type ordinary non-sensitive text when AI control is enabled. Private-network addresses are blocked. Credentials, file uploads, form submissions, sends, purchases, deletion, and other consequential controls must be completed by the user in the live view.

File transfers are explicit: choose a file already in the local workspace, choose the visible file-input target, and confirm before sending it to the site. Browser downloads are archived by Hyperbrowser and may be saved back into the local workspace after the archive is ready. Transfers are limited to 25 MB. This moves file bytes through the app service and Hyperbrowser, so review the destination and Hyperbrowser usage before confirming. The activity panel records action type, site origin, and outcome only; it does not store typed text or file contents. Local files and site trust settings are not synced or backed up.

Hyperbrowser usage may incur charges under its current plan. Review its current pricing and session limits before configuring the service. Keep the service URL on HTTPS and restrict `BROWSER_WORKSPACE_ORIGINS` to the exact deployed web origin.

Web research routes (`/api/research/status`, `/api/research/search`, `/api/research/read`) need the same signed-in session and allowed origin as the browser routes. Search queries and the https page addresses the app reads are sent to Tavily. Review Tavily's current terms and plan limits before relying on it.

## AI provider keys (Phase 5)

Saved AI keys are encrypted on this service and kept per signed-in account. Set these before use:

- `AI_CREDENTIAL_KEY`: 32 random bytes, base64. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` and keep it secret. Losing it makes saved keys unreadable, so users re-enter them. Saving and chatting fail closed without it.
- Apply `supabase/ai-provider-slots.sql` to the Supabase project once.
- `BROWSER_WORKSPACE_ORIGINS` must include the app origin (already required).

Routes: `GET /api/ai/slots` (masked), `PUT /api/ai/slots/:n`, `DELETE /api/ai/slots/:n`, and `POST /api/ai/groq/chat?slot=n`. Keys are never returned after saving. Chat requests are checked against the provider model allowlist before they are sent.
