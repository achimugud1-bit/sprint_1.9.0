# Browser service (rebuild, work in progress)

Backend for the hosted browser workspace. Contract: `spec/contracts/browser-api.md`.
Machine-readable copies: `browser-service/contracts/browser-api.openapi.json` and `contracts/error-codes.json`.

**Status:** not deployed. The Render service still runs the legacy `browser-service/` at the repository root.
This folder is the rebuild and is not wired to Render. Switching the entry point is a separate, owner-approved change.

## Run and test

```sh
npm ci            # reproducible install from package-lock.json (Node >= 22)
npm test          # unit, HTTP contract, integration tests (no network, no live services)
npm run start     # server.mjs, listens on 0.0.0.0:$PORT (default 8787)
```

Database RLS tests run separately, against a real local Postgres, from `test/db/`:

```sh
cd test/db && npm ci && npm test
```

They apply the existing WP1 migrations (copies in `test/db/fixtures/`, unchanged) to a throwaway cluster.
They never touch a live Supabase project.

## Configuration (existing variable names)

| Variable | Required | Notes |
|---|---|---|
| `BROWSER_SUPABASE_URL` | yes | Server-side project pin (https origin). Missing or malformed: API returns 503 `SERVICE_MISCONFIGURED`. |
| `HYPERBROWSER_API_KEY` | yes | Server-side only. Never logged or returned. |
| `BROWSER_WORKSPACE_ORIGINS` | yes | Comma-separated exact origins. Requests without an allowed Origin are refused. |
| `PORT` | no | Default 8787. |
| `BROWSER_MAX_UPLOAD_BYTES`, `BROWSER_MAX_DOWNLOAD_BYTES` | no | Default 25 MB each. |
| `BROWSER_MAX_UPLOAD_BODY_BYTES` | no | Default matches the existing upload body cap. |
| `BROWSER_PROVIDER_TIMEOUT_MS`, `BROWSER_AUTH_TIMEOUT_MS` | no | Defaults 20 s and 8 s. |

Startup never crashes on configuration. `/health` stays up for the Render health check, and `/health/ready` returns 503 until configuration is complete.

## Routes

| Method | Path | Success |
|---|---|---|
| GET | `/health` | `{ ok: true }` |
| GET | `/health/ready` | `{ ok: true }` or 503 |
| POST | `/api/browser/sessions` | 201 `BrowserSession` |
| GET | `/api/browser/sessions/:id` | `BrowserSession` |
| DELETE | `/api/browser/sessions/:id` | `{ ok, warning?, alreadyStopped? }` |
| POST | `/api/browser/sessions/:id/action` | `BrowserActionResult` (may include `approvalToken`) |
| POST | `/api/browser/sessions/:id/upload` | `{ page, fileName }` |
| GET | `/api/browser/sessions/:id/downloads` | `{ status, downloads }` |
| GET | `/api/browser/sessions/:id/downloads/:downloadId` | legacy `{ filename, mimeType, base64 }` |
| GET | `/api/browser/sessions/:id/downloads/:downloadId/content` | raw archive bytes (additive) |

Errors keep `error` as a string and add `code`, `retryable` and `requestId`. The codes are in `contracts/error-codes.json`.
Clients should branch on `code`, not on the message text.

## Security design

- Request order: origin, then project pin, then token verification, then body parsing, then the handler. Foreign project: 403 `PROJECT_NOT_SUPPORTED`, before any auth or provider call.
- Auth uses the user's access token and the public anon key. No service-role key is read or sent.
- Every registry query is filtered by the caller's user ID and also goes through RLS. Missing and foreign sessions are both 404.
- Restart: an owned row with no in-memory connection is 409 `SESSION_STATE_CONFLICT`, never a permanent 404. The next start reclaims that user's own orphans only.
- Provider writes (create, stop, upload) are never retried. Create is attempted once.
- Browser actions go through a server-side gate. Client `approved: true` is ignored. Consequential controls need a token that is random, expires in 120 s, is single-use, and is bound to user, session, action and target fingerprint. Passwords and file inputs are human-only.
- `click_at` with no recognized element returns a manual-control result and does not click.
- Downloads: provider links must be https, and the byte limit is enforced while reading.
- Logs are JSON with redacted keys (tokens, keys, page text, bodies). Error responses never include provider or database response bodies.

## Known limitations

- **Single instance only.** Session connections and approval tokens live in process memory.
- **DNS is not resolved** in the URL policy. A public-looking name that resolves to a private address is not caught. This matches the current service.
- **The raw download route buffers** up to the byte limit before sending. It is bounded, but it is not true streaming.
- **No rate limiting is implemented.** `RATE_LIMITED` (429) exists in the error table, but no limiter runs and `src/limits/` is empty.
- **Not tested against live services:** real Playwright/CDP, Hyperbrowser, and Supabase REST/Auth. Those paths are covered only by fakes and the local Postgres RLS tests.
- **Upload from the workspace** is allowed as before, and is not gated by the action policy.
- **Root `npm test`** does not run this folder yet. Wiring it in means changing the root `package.json`, which needs owner review.

## Migrations

No new migration is required. The rebuild uses the existing `browser_sessions` table as the WP1 migrations define it (status check, RLS policy, grants). Nothing has been applied to any live database.
