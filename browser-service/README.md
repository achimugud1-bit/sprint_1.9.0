# Hosted AI browser

This is the small Node service used by the web-only AI workspace. It connects a visible Browserbase session to Playwright and keeps the Browserbase API key off the client. The Android app does not expose this feature.

## Deploy

Deploy `browser-service/` as a single long-running Node 22+ service. Install its production dependency and run `npm start` from this directory. Use one service instance: active session handles live in process memory. The hosted browser sessions expire after 30 minutes, and the service closes the previous session when a new one is started for the same signed-in user.

Set these service environment variables:

- `BROWSERBASE_API_KEY`: secret API key from Browserbase. Never put this in the web build or GitHub variables.
- `BROWSER_WORKSPACE_ORIGINS`: comma-separated exact HTTPS origins allowed to call the service, for example `https://sprint.example.com`.
- `PORT`: optional; defaults to `8787`.

The web service verifies each request's access token against the Supabase project configured in Sprint Command. Users must already be signed in to cloud sync. Only session state and the live view URL are returned to that same signed-in user.

## Configure the web build

In the GitHub repository, add the Actions repository variable `VITE_BROWSER_SERVICE_URL` with the deployed service's base URL, without a trailing slash. The Android workflow already passes this variable into the Vite web build. When unset, the workspace remains available for local files but browser-session controls stay disabled.

Do not put the Browserbase key in the Vite variable. The browser service owns that secret.

## Use and privacy

The file shelf uses a separate IndexedDB database on the current web origin. Pictures, PDFs, and supported text documents stay on this device and are not added to Sprint Command sync, JSON backups, or the hosted browser automatically. Choose **Attach to chat** to pass a file through the existing Thiã attachment flow.

Starting a hosted browser is a deliberate user action. The live view can be watched and manually controlled. Thiã can inspect pages, navigate to public HTTP(S) addresses, click ordinary controls, and type ordinary non-sensitive text when AI control is enabled. Private-network addresses are blocked. Credentials, file uploads, form submissions, sends, purchases, deletion, and other consequential controls must be completed by the user in the live view.

Browserbase usage may incur charges under its current plan. Review its current pricing and session limits before configuring the service. Keep the service URL on HTTPS and restrict `BROWSER_WORKSPACE_ORIGINS` to the exact deployed web origin.
