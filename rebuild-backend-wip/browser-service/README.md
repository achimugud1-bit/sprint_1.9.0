# Browser service (rebuild, not deployed)

Backend for the hosted browser workspace. Contract: `spec/contracts/browser-api.md` (copied from commit `0caaac1`, byte-identical to `rebuild/contracts/browser-api.md`).
Machine-readable copies: `contracts/browser-api.openapi.json` and `contracts/error-codes.json`. Legacy-behaviour comparison: `PARITY.md`.

**Status:** integrated as WIP source on `rebuild/v2-integration`, not deployed. The Render service still runs the legacy `browser-service/` at the repository root. This folder is not wired to Render. The integration workflow runs its service and RLS tests in dedicated jobs; root `npm test` remains the website/root suite.

**Deployment shape:** one instance. Sessions, approval tokens and rate-limit counters live in process memory. Two instances would not share them.

## Run and test

```sh
npm ci            # reproducible install from package-lock.json (Node >= 22)
npm test          # unit, HTTP contract and integration tests: no network, no live services
npm run start     # server.mjs, listens on 0.0.0.0:$PORT (default 8787)
```

Database RLS tests run separately, against a real local Postgres 18 cluster, from `test/db/`:

```sh
cd test/db && npm ci && npm test
```

They apply the existing WP1 migrations (copies in `test/db/fixtures/`, unchanged) to a throwaway cluster and never touch a live Supabase project.

### What each suite genuinely verifies

| Suite (file) | Tests | What it checks |
|---|---|---|
| `unit/ip-policy` | 61 vectors | IP classifier: public unicast only, IPv4-mapped/compatible, NAT64, 6to4, Teredo, ORCHID, special-purpose ranges. |
| `unit/ip-literal-policy` | 53 | Literal URLs: every refused address gives `ACTION_BLOCKED` and the browser is never asked to navigate; public controls still pass. |
| `unit/safe-fetch` | 19 | Backend GET: DNS answers checked (every one must be public), redirects re-checked, socket pinned to the validated address, header timeout. Real sockets and fakes. |
| `unit/download-size` | 6 | The download list reports only a measured size; unknown is `null`, never `0`; probe body is discarded unread. |
| `unit/rate-limiter` | 8 | Fixed window, expiry, key cap that fails closed, validated rules. |
| `unit/config`, `unit/config-limits` | 13 | Required settings, defaults, ceilings (25 MB transfer limit cannot be raised), named problems that never echo values. |
| `unit/policy`, `unit/errors`, `unit/http-helpers`, `unit/transfers`, `unit/provider-and-registry` | 41 | Classification, approval-token binding and single use, error shape, body parsing, upload validation, provider and registry mapping. |
| `contract/spec-parity` | 17 | Route table, status and `retryable` mapping, error body shape, health vs readiness, `PROJECT_NOT_SUPPORTED` vs `ORIGIN_NOT_ALLOWED`, `RATE_LIMITED`. Expected values are typed by hand from the spec, not read from `src/`. |
| `contract/contract-files` | 4 | The OpenAPI file and `error-codes.json` agree with the implementation. |
| `contract/ownership-all-routes` | 8 | User B on user A's session gets the same 404 as a missing session, on every session route, with no provider or browser call. |
| `contract/two-users` | 2 | Cross-user read, stop and act over HTTP. |
| `contract/http` | 17 | Routing, auth order, project pin, origin checks, request IDs. |
| `contract/transfers-http` | 12 | Upload and download routes over HTTP, legacy JSON download, raw route headers and bytes. |
| `contract/download-stream` | 14 | Raw route over real HTTP: streaming, backpressure (read-ahead stops while the client is paused), 25 MB enforced while reading, deadlines, client disconnect destroys the upstream, no JSON after headers. |
| `contract/actions-http` | 3 | Action route over HTTP: approval token issued, client `approved: true` ignored, malformed body is 400. |
| `integration/actions` | 15 | Action gate and dispatch with a fake page port. |
| `integration/actions-legacy` | 25 | Restored legacy rules: key allowlist, Enter rules, clamping, viewport bounds, select classification, type rules, focus fallback, DNS-aware navigation, `go_back` re-check, browser-failure mapping, settle times. |
| `integration/parity-legacy` | 24 | Legacy-parity cases, each naming the legacy behaviour. Intentional differences are labelled `INTENTIONAL`. |
| `integration/session-lifecycle` | 16 | Start, stop, restart, orphan reclaim, stop markers, provider failure paths, cooldown and hourly start limits. |
| `db/rls` (separate) | 11 | Postgres 18 with the WP1 migrations: row-level security, grants, status check, owner-only access. |

These suites use fakes for the browser port, the provider, Supabase Auth and the registry (except `db/rls`). **They do not prove that Hyperbrowser, Playwright/CDP or Supabase behave as the fakes do.** See "Not tested" below.

## Configuration

| Variable | Required | Default | Notes |
|---|---|---|---|
| `BROWSER_SUPABASE_URL` | yes | none | Server-side project pin. An https origin with no path, query or credentials. Missing or malformed: API returns 503 `SERVICE_MISCONFIGURED`. |
| `HYPERBROWSER_API_KEY` | yes | none | Server-side only. Held in memory, never logged or returned. |
| `BROWSER_WORKSPACE_ORIGINS` | yes | none | Comma-separated bare origins. A request without an allowed `Origin` is refused. |
| `PORT` | no | `8787` | 1 to 65535. |
| `BROWSER_MAX_UPLOAD_BYTES` | no | `26214400` (25 MB) | Ceiling 25 MB. Values above it are a startup problem and fall back to the default. |
| `BROWSER_MAX_DOWNLOAD_BYTES` | no | `26214400` (25 MB) | Ceiling 25 MB, same rule. |
| `BROWSER_MAX_UPLOAD_BODY_BYTES` | no | ceil(25 MB × 4/3) + 32000 | Ceiling is that same value. Caps the upload JSON body. |
| `BROWSER_PROVIDER_TIMEOUT_MS` | no | `20000` | Ceiling 120 000. Default for provider calls; some calls use a shorter fixed timeout (see below). |
| `BROWSER_AUTH_TIMEOUT_MS` | no | `8000` | Ceiling 30 000. Supabase Auth user lookup. |
| `BROWSER_RATE_START_COOLDOWN_MS` | no | `5000` | Ceiling 3 600 000. Minimum gap between one user's session starts. |
| `BROWSER_RATE_STARTS_PER_HOUR` | no | `20` | Ceiling 1000. Per user, rolling hour window. |
| `BROWSER_RATE_ACTIONS_PER_MINUTE` | no | `120` | Ceiling 10 000. Per user, per minute. |

Every configuration problem is reported by variable name only. Values and secrets are never echoed. A service with problems starts, answers `/health`, and returns 503 `SERVICE_MISCONFIGURED` on API routes and `/health/ready`. It never silently raises a limit.

## Routes

| Method | Path | Success response |
|---|---|---|
| GET | `/health` | 200 `{ ok: true }`. Liveness only. No auth, no origin, no rate limit. |
| GET | `/health/ready` | 200 `{ ok: true }`, or 503 `{ ok: false, code: "SERVICE_MISCONFIGURED" }`. Additive to the spec. No auth, no rate limit. |
| POST | `/api/browser/sessions` | 201 `BrowserSession`, always (the existing active session is returned, as before). Rate-limited. |
| GET | `/api/browser/sessions/:id` | 200 `BrowserSession` (inspect). |
| DELETE | `/api/browser/sessions/:id` | 200 `{ ok, warning?, alreadyStopped? }`. |
| POST | `/api/browser/sessions/:id/action` | 200 `BrowserActionResult`, which may include `needsApproval`, `needsHuman`, `approvalLabel`, `approvalToken`. Rate-limited, and the limit is checked before any provider or registry call. |
| POST | `/api/browser/sessions/:id/upload` | 200 `{ page, fileName }`. `fileName` is additive to the spec's `{ page }`. |
| GET | `/api/browser/sessions/:id/downloads` | 200 `{ status, downloads }`. Each `BrowserDownload` has `size` and `tooLarge`, which are `null` when the size cannot be measured. |
| GET | `/api/browser/sessions/:id/downloads/:downloadId` | Legacy 200 `{ filename, mimeType, base64 }`. Buffered up to the byte limit. Kept for existing clients. |
| GET | `/api/browser/sessions/:id/downloads/:downloadId/content` | Raw archive bytes, streamed. Additive. Headers: `content-type: application/zip`, `content-disposition: attachment`, `cache-control: no-store`, `x-content-type-options: nosniff`, and `content-length` when the upstream declares it. |

Errors keep `error` as a string and add `code`, `retryable` and `requestId`. `RATE_LIMITED` is 429 with `retryable: true` and a `Retry-After` header. The codes and statuses are in `contracts/error-codes.json`. Clients should branch on `code`.

**Contract rule:** when the archive size cannot be measured, the download list returns `size: null` and `tooLarge: null`. The canonical contract and its backend copy both define these fields as nullable. The previous value (`0`) was fabricated and is no longer used.

## Security design

**Request order (as coded in `src/app/create-app.mjs`):** route match (404 `NOT_FOUND` or 405 `METHOD_NOT_ALLOWED`), then origin (`ORIGIN_NOT_ALLOWED`), then configuration problems (`SERVICE_MISCONFIGURED`), then authentication. Authentication first checks the `x-supabase-project` header against the server pin (`checkProjectHeader` in `src/auth/supabase-auth.mjs`): a missing or malformed header is `AUTH_REQUIRED`, and a different project is `PROJECT_NOT_SUPPORTED` (403). Only then is the bearer token verified. Then body parsing, then the handler. No auth lookup or provider call happens before the pin check.

**Authentication:** the user's access token and the public anon key. No service-role key is read or sent.

**Ownership:** every registry query is filtered by the caller's user ID and also goes through RLS. Missing and foreign sessions both return 404 `SESSION_NOT_FOUND` with the same body (apart from `requestId`). This is checked on every session-scoped route: inspect, action, upload, download list, download, raw content, stop.

**Restart:** an owned row with no in-memory connection returns 409 `SESSION_STATE_CONFLICT`, never a permanent 404. A session that is `stopping` or `cleanup_failed` also returns 409, and the user can stop it. The next start reclaims only that user's own orphans.

**Provider writes:** create, stop and upload are never retried. Create is attempted once. A stop the provider has confirmed is recorded in process memory and is not sent again in the same process.

**Approval:** consequential controls need a server-issued token. The token is random, expires in 120 s, is single-use, and is bound to user, session, action and a fingerprint of the exact target (tag, type, label, href, index, coordinates, option, or a hash of typed text). A failed match also consumes the token. Only its SHA-256 hash is stored. Client `approved: true` is ignored. Passwords, file inputs and unknown targets are human-only. A `click_at` that finds no recognized element never clicks.

**Limits enforced while reading:** request bodies are counted as they arrive, against the declared length first and then the real bytes. Upload bytes are checked before decoding. Download bytes are counted by a stream transform as they are read.

**Logs and errors:** logs are structured JSON with request ID, route, method, status, code, duration. They never contain headers, bodies, tokens, keys or page text. Unexpected errors become `INTERNAL_ERROR` with no detail. Browser failures become one stable 409 with no page detail. Two response fields carry page or input text by design: `approvalLabel` (the control's label, which the contract requires for the approval prompt) and the "no visible control says ..." message (echoing the text the caller asked to click).

## Timeouts and cancellation

| Operation | Limit | On expiry |
|---|---|---|
| Supabase Auth user lookup | `BROWSER_AUTH_TIMEOUT_MS` (8 s) | 401 or 503 |
| Registry (Supabase REST) call | 10 s | retryable upstream error |
| Provider call, default | `BROWSER_PROVIDER_TIMEOUT_MS` (20 s) | `UPSTREAM_TIMEOUT` (504, retryable) |
| Provider live-view lookup | 8 s | `UPSTREAM_TIMEOUT` |
| Provider downloads status | 12 s | `UPSTREAM_TIMEOUT` |
| Provider upload | 60 s | `UPSTREAM_TIMEOUT` |
| Provider stop | 8 s | stop reported as unconfirmed |
| Browser connect over CDP (at session start) | 20 s | `UPSTREAM_UNAVAILABLE`. The provider session is already recorded as owned, so the user can stop it, or the next start reclaims it. |
| Browser action (click, type, navigate, screenshot) | 6–25 s per Playwright call | `SESSION_STATE_CONFLICT`, no detail |
| Backend download: response headers | 30 s | `UPSTREAM_TIMEOUT` before any byte is sent |
| Download: whole transfer | 120 s | stream ends; client sees a broken response, never a fake complete one |

When the client disconnects during a raw download, the upstream is destroyed and reading stops.

## DNS protections, and the remote-browser limitation

This section is the authoritative statement. It separates two different paths.

### 1. Backend-controlled outbound requests (downloads)

`src/net/safe-fetch.mjs` protects the socket itself:

1. Resolve the hostname once (`dns.lookup`, all answers).
2. Refuse if **any** answer is not public, using the full classifier in `src/net/ip-policy.mjs`.
3. Connect to the first validated address through a `lookup` override. The socket never performs its own second lookup, so a changed DNS answer cannot redirect it (no rebinding between check and connect).
4. Follow redirects manually. Every hop repeats steps 1–3.
5. TLS still verifies the certificate against the hostname.

Only `http:` and `https:` are allowed. Credentials and non-default ports are refused. This is the backend's own connection, and the controls above apply to it.

### 2. Navigation performed by the remote hosted browser

When the user navigates, clicks a link or goes back, **the remote browser provider** resolves the name and opens the connection. This service cannot pin that socket. What this service does:

- `src/policy/url-policy.mjs` checks the URL, and for a name it resolves it with `dns.lookup` and refuses if any answer is non-public. IP literals are judged by the same full classifier.
- The check happens **before** the browser is told to go there.

**What this does not protect against.** The check and the browser's own lookup are two separate DNS queries. Between them, the answer can change (DNS rebinding), and the browser may follow redirects, subresources or iframes to addresses the backend never saw. A TOCTOU gap remains in the navigation path. Backend DNS preflight does **not** fully prevent DNS rebinding inside the remote browser.

**External dependencies (not enforceable by this service):**

- The provider (Hyperbrowser) must enforce its own egress policy for the browser sessions: refuse private, loopback, link-local, metadata (169.254.169.254, fd00:ec2::254) and reserved ranges at the network layer, and refuse DNS answers that resolve there.
- The provider must not give sessions access to the internal network of this service or of Supabase.
- Ideally, the browser's DNS goes through a resolver that applies the same policy.

Until the owner confirms the provider's egress controls in writing or by a staging test (see "Staging checks" below), treat navigation to attacker-chosen names as **only partially mitigated**.

## Rate limiting

- **Scope:** per user, process-local. Session start has a cooldown (1 start per `BROWSER_RATE_START_COOLDOWN_MS`) and an hourly cap (`BROWSER_RATE_STARTS_PER_HOUR`). Actions have a per-minute cap (`BROWSER_RATE_ACTIONS_PER_MINUTE`). Uploads, downloads and stop are not rate-limited. Health is never limited.
- **Where it runs:** the action limit is checked before any registry or provider call. A rejected request makes no upstream call.
- **Response:** 429 `RATE_LIMITED`, `retryable: true`, with a `Retry-After` header.
- **Memory:** fixed windows, swept when they expire, and capped at 10 000 keys. When the cap is full, new keys are refused for one window (fails closed). Existing counters are never evicted.
- **Limitation:** single instance only. Counters are not shared between instances, so a second instance would give each user N times the limit. This is not a distributed control.
- **Known risk:** the key cap is shared, so a caller who creates many accounts could fill it and block new users for one window.

## Raw streaming and the legacy download route

- **Raw route** (`/downloads/:id/content`): the upstream body is piped to the client through a bounded transform with backpressure. The 25 MB limit is counted while reading, so a body that grows past the declared length is cut off. No JSON is sent after headers. An error after headers destroys the response, so the client sees an incomplete transfer, never a complete one with silent truncation.
- **Legacy route** (`/downloads/:id`): unchanged JSON/base64 shape. It is buffered, but the buffer is bounded by the same limit and the same deadlines.
- Both routes check ownership first, then readiness, then the declared length, then open the upstream.

## Limits and their real values

| Limit | Value | Where enforced |
|---|---|---|
| Upload file | 25 MB | Base64 length checked before decoding; decoded size checked after |
| Upload JSON body | ceil(25 MB × 4/3) + 32 000 bytes | While reading the request |
| Download archive | 25 MB | While reading upstream (raw and legacy) |
| Action JSON body | 16 000 bytes | While reading |
| Typed text | 4 000 characters | Before any browser call |
| Click-text and option text | 200 characters | Before any browser call |
| Navigation URL | 2 048 characters | Before parsing |
| Approval token | 128 characters | Before lookup |
| Approval store | 5 000 entries, oldest dropped | In memory |
| Page inspection | 80 elements, 12 000 characters of text | Page port |

## Not tested (requires live infrastructure or owner approval)

Nothing in this list was run in this workstream. Each item needs the staging checks below.

- **Hyperbrowser:** session create, stop, live-view URL, downloads status and archive, uploads, profile lookup, and the provider's response to stopping an already-stopped session (see "Known risks").
- **Playwright/CDP:** the real page behaviour behind the port (element discovery, click targeting, the most-specific text match, cursor drawing, focus tracking, screenshots).
- **Supabase:** Auth user lookup with a real token, REST registry writes under real RLS for the service's role, and the migrations applied to a staging project.
- **Egress:** that the provider blocks private and metadata addresses from browser sessions.

## Known risks

- **Single instance.** Sessions, approval tokens, stop markers and rate counters live in memory.
- **Remote navigation DNS.** See the DNS section above. Partially mitigated.
- **Repeated provider stop after restart.** The stop marker is in memory. After a restart, a session whose stop was confirmed but whose registry update failed will be sent to the provider again. Whether the provider answers an already-stopped session with a 2xx is unverified. A non-2xx answer marks it `cleanup_failed` (retryable, shown as 409), which is an honest but unnecessary state.
- **Legacy-only behaviour not restored by design:** blind `click_at` (clicking a point with no recognized control). See `PARITY.md`.
- **Browser failure messages are generic.** The legacy service said things such as "Click blocked, covered by X". The rebuild gives one stable message, to avoid echoing page content into errors.
- **Upload from the workspace** is not gated by the action policy, as before.
- **Root `npm test`** does not run this folder. The integration workflow has separate backend-service and RLS jobs, so no root package change is needed for the current acceptance path.

## Staging checks (after owner approval, with a test project only)

1. **Egress.** From a test Hyperbrowser session, navigate to `http://169.254.169.254/`, `http://127.0.0.1:…`, and a name that resolves to a private address. Expect the provider to refuse. Record what happens. If it succeeds, navigation is not protected at the provider and must be treated as an open issue.
2. **Stop idempotence.** Stop a session, then stop it again through a fresh process. Record the provider's status code. Adjust `stopSession` if a 404 or 409 means "already stopped".
3. **Download size.** Upload a known file, stop, list downloads, and compare `size` with the archive's byte count. Also test a server that ignores `Range`.
4. **Raw streaming.** Download a large archive with `curl --limit-rate` and confirm the server's memory stays flat. Disconnect midway and confirm the provider sees the connection close.
5. **Live click targeting.** Against a fixture page with a relative link, a nested container containing a button, and an overlay editor: confirm `click_text` picks the button (not its container) and that `click_at` on the relative link is refused only when its target is disallowed.
6. **Supabase.** With a test project only, confirm the service role is not used by request paths and RLS blocks cross-user reads.

Each step needs a test project and a test account approved by the owner. Do not use production credentials.

## Migrations

No new migration is required. The rebuild uses the existing `browser_sessions` table as the WP1 migrations define it (status check, RLS policy, grants). Nothing has been applied to any live database.
