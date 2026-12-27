# Sprint Command Browser API — Shared Contract

**Contract ID:** SC-BROWSER-API-1  
**Source implementation:** `browser-service/server.mjs` and `src/lib/browserService.ts` at `22b77a5ebe45ad173a913379c380f155860e289a`  
**Rule:** Frontend (Gemini) and backend (Arena) implement this same contract. Do not independently rename paths or fields.

## 1. Transport and authentication

Base URL is the existing `VITE_BROWSER_SERVICE_URL` value. Requests use HTTPS in production and send:

- `Authorization: Bearer <Supabase access token>`
- `x-supabase-project: <effective Supabase project URL>`
- `x-supabase-anon-key: <public/anon key>`
- `Content-Type: application/json` for JSON requests

The backend validates the project header against server environment variable `BROWSER_SUPABASE_URL` before authentication, registry or provider calls. It then verifies the user's access token against that pinned project. The access token and public key are never replaced by a service-role key.

The server permits only configured exact origins from `BROWSER_WORKSPACE_ORIGINS`. Hyperbrowser API credentials remain server-side in `HYPERBROWSER_API_KEY`.

## 2. Existing routes to preserve

| Method | Path | Purpose | Success response |
|---|---|---|---|
| POST | `/api/browser/sessions` | Start or return the caller's active session | `BrowserSession` (201 when created) |
| GET | `/api/browser/sessions/{sessionId}` | Resume session and inspect current page | `BrowserSession` |
| DELETE | `/api/browser/sessions/{sessionId}` | Stop only the caller's session | `{ ok: true, warning?: string, alreadyStopped?: boolean }` |
| POST | `/api/browser/sessions/{sessionId}/action` | Perform one browser action | `BrowserActionResult` |
| POST | `/api/browser/sessions/{sessionId}/upload` | Upload a workspace file | `{ page: BrowserPageState }` |
| GET | `/api/browser/sessions/{sessionId}/downloads` | List downloads | `{ downloads: BrowserDownload[] }` |
| GET | `/api/browser/sessions/{sessionId}/downloads/{downloadId}` | Fetch a download | Legacy JSON/base64 response retained during transition |

Also preserve `GET /health` as the existing liveness endpoint. A separate readiness endpoint may be added without changing the Render health-check path.

## 3. Core types

### BrowserSession

```ts
interface BrowserSession {
  sessionId: string;
  liveViewUrl: string;
  page: BrowserPageState;
}
```

### BrowserPageState and BrowserControl

```ts
interface BrowserPageState {
  url: string;
  title: string;
  text: string;
  elements: BrowserControl[];
  activeDialog?: string | null;
  moreControls?: number;
}

interface BrowserControl {
  index: number;
  tag: string;
  type: string;
  label: string;
  role: string;
  disabled: boolean;
  href: string;
  formId: boolean;
  inView?: boolean;
  covered?: boolean;
  editable?: boolean;
  options?: string[];
}
```

### BrowserDownload and BrowserScreenshot

```ts
interface BrowserDownload {
  id: string;
  filename: string;
  mimeType: string;
  size: number | null;
  tooLarge: boolean | null;
}

interface BrowserScreenshot {
  mime: string;
  base64: string;
  width: number;
  height: number;
}
```

### BrowserActionResult

```ts
interface BrowserActionResult {
  page?: BrowserPageState;
  needsHuman?: boolean;
  needsApproval?: boolean;
  approvalLabel?: string;
  reason?: string;
  screenshot?: BrowserScreenshot;
  // New contract field: short-lived opaque token issued by the server
  // when needsApproval is true.
  approvalToken?: string;
}
```

### BrowserAction union

Existing actions remain supported:

```ts
type BrowserAction =
  | { action: 'inspect' }
  | { action: 'screenshot' }
  | { action: 'click_at'; x: number; y: number; button?: 'left' | 'right' | 'double'; approvalToken?: string }
  | { action: 'navigate'; url: string; approvalToken?: string }
  | { action: 'click'; index: number; approvalToken?: string }
  | { action: 'click_text'; text: string; approvalToken?: string }
  | { action: 'type'; index: number; text: string; approvalToken?: string }
  | { action: 'press_key'; key: string; approvalToken?: string }
  | { action: 'select_option'; index: number; option: string; approvalToken?: string }
  | { action: 'scroll'; direction: 'up' | 'down' | 'top' | 'bottom'; amount?: number }
  | { action: 'go_back' }
  | { action: 'wait'; ms?: number };
```

Approval-token details:
- The server, not the browser client, decides whether an action is consequential.
- The server issues a cryptographically random, short-lived, single-use token bound to the authenticated user, session, intended action and target/control fingerprint.
- The client submits that token only after the user explicitly approves the specific action.
- A raw `approved: true` client field is never sufficient.
- A missing/changed/expired target requires a fresh approval.
- If `click_at` cannot identify a target, it must not proceed as an unguarded click; return a manual-control result or reject safely.

## 4. Error response compatibility

Keep `error` as a plain string because the current frontend reads `body.error`. Add stable fields:

```json
{
  "error": "Human-readable message",
  "code": "SESSION_NOT_FOUND",
  "retryable": false,
  "requestId": "opaque-request-id"
}
```

For backward compatibility, older clients may ignore `code`, `retryable` and `requestId`. New clients must branch on `code`, not message text. Keep the existing exact project-mismatch discriminator:

- HTTP 403
- `code: "PROJECT_NOT_SUPPORTED"`

Do not classify every 403 as a Supabase project mismatch; disallowed-origin 403 remains distinct.

Recommended status/code mapping:

| HTTP | Code | Meaning |
|---|---|---|
| 400 | `INVALID_REQUEST` | Invalid JSON or request fields |
| 401 | `AUTH_REQUIRED` | Missing/invalid identity or malformed project header |
| 403 | `ORIGIN_NOT_ALLOWED` | Origin rejected |
| 403 | `PROJECT_NOT_SUPPORTED` | Project does not match server pin |
| 404 | `SESSION_NOT_FOUND` | Missing or not-owned session; do not disclose another user's existence |
| 409 | `SESSION_STATE_CONFLICT` | Valid session but operation conflicts with lifecycle state |
| 413 | `TRANSFER_TOO_LARGE` | Request or file exceeds configured limit |
| 422 | `ACTION_BLOCKED` / `ACTION_REQUIRES_APPROVAL` | Policy refusal or explicit approval required |
| 429 | `RATE_LIMITED` | Caller reached a defined limit |
| 502 | `UPSTREAM_UNAVAILABLE` | Provider or registry dependency failed |
| 503 | `SERVICE_MISCONFIGURED` / `SERVICE_UNAVAILABLE` | Required configuration or service unavailable |
| 504 | `UPSTREAM_TIMEOUT` | Bounded upstream request timed out |

Do not retry browser writes. Read-only retries are limited to explicitly retryable failures and must be bounded.

## 5. Transfers

Keep the current download-list shape. Preserve the old download JSON/base64 response while adding an additive streaming-content route for the new client. The new frontend should support the streaming response and fall back to the legacy response if the route is not yet available. This keeps frontend-first and backend-first deployment orders compatible.

Enforce byte limits while reading/streaming, not only after fully buffering the payload. Keep the existing 25 MB policy unless a separately reviewed decision changes it.

## 6. Compatibility tests required

- Existing routes, methods, success shapes and field names remain valid.
- Correct pinned project succeeds; foreign/missing/malformed project fails before auth/provider calls.
- `PROJECT_NOT_SUPPORTED` is distinguished from generic origin 403.
- Two users cannot inspect, act on, upload, download or stop each other's session.
- A restart does not turn a registered resumable session into a misleading permanent 404.
- Client timeout/abort never retries a non-idempotent action.
- Legacy and streaming downloads both work during transition.
- The API contract is tested from both frontend and backend suites.
