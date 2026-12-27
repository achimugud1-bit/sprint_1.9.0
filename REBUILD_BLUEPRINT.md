# Sprint Command Full Rebuild Blueprint

> **Current delivery scope (owner clarification): website/PWA only. Native Android APK builds and physical-device/WebView checks are out of scope for this delivery. Keep existing Android project files intact; do not make them release gates.**

**Blueprint:** SC-REBUILD-V2  
**Status:** Architecture baseline for the parallel rebuild  
**Source branch:** `arena/cf12a188-sprint-1-9-0`  
**Source commit:** `22b77a5ebe45ad173a913379c380f155860e289a`  
**Integration branch:** `rebuild/v2-integration`

## 1. Mission

Rebuild the Sprint Command application with a clear, testable architecture while preserving the existing product, data, external services, deployment targets, and user-facing behaviour.

This is an implementation rewrite, not a new product or infrastructure migration.

The original Arena branch is the protected reference and eventual integration target. All rebuild work happens on the dedicated rebuild branches. Nothing is deployed during development.

## 2. Non-negotiable preservation rules

1. Keep the same GitHub repository, existing Arena branch, Vercel project, Render service, Supabase project, Hyperbrowser account, and existing external integrations.
2. Keep the frontend at the repository root so the existing Vercel root/build assumptions do not needlessly change.
3. Keep the browser service rooted at `browser-service/`; preserve its Render root directory, start command (`npm run start`), and existing environment-variable names.
4. Keep the existing public application URL, browser-service URL, Supabase project identity, and API endpoint paths.
5. Preserve all 11 application routes and current Sprint Command functionality: 84-day plan, records, evidence, local-first storage, optional cloud sync, Thiã AI, browser workspace, PWA, and Android/Capacitor support.
6. Preserve existing users' local records, evidence blobs, chats, settings, cloud configuration, and backup compatibility. No destructive local or cloud migration.
7. Never place Supabase service-role credentials or the Hyperbrowser secret in frontend code. Browser requests continue using the signed-in user's access token and public/anon key, with the server-side Supabase project pin.
8. Do not run production SQL, change production environment variables, deploy, push to the Arena branch, or merge until the owner explicitly approves the final release actions.

## 3. Deployment-compatible repository layout

The rebuild will remain a Vite application at the repository root and a standalone Render service under `browser-service/`. We are deliberately **not** moving the web application into `apps/web/`: that would change Vercel's root directory and build assumptions without delivering a product benefit.

### Target frontend structure

```text
src/
  app/
    bootstrap/        # app startup and dependency composition
    layout/           # desktop/mobile shell and navigation
    providers/        # app-wide providers
    router/           # route definitions and route boundaries
  features/
    auth/
    sprint/
      day/
      coach/
      guide/
    outreach/
    money/
    ritual/
    evidence/
    settings/
    sync/
    backup/
    ai/
      chat/
      runner/
      orchestration/
      tools/
      approvals/
      providers/
        groq/
    browser/
      client/
      workspace/
      downloads/
  entities/
    task/
    outreach/
    money/
    evidence/
    user/
  shared/
    components/
    hooks/
    lib/
    types/
    styles/
  data/
    plan/              # canonical 84-day plan and immutable plan data
```

Responsibilities:
- `app/` composes features and handles application lifecycle; it must not become a dumping ground for business logic.
- `features/` contains user-facing use cases and feature-specific UI/state.
- `entities/` contains core domain types and rules shared by features.
- `shared/` contains reusable primitives without Sprint-specific business rules.
- `data/plan/` owns the canonical sprint plan and verification inputs.

Existing files may remain temporarily while a feature is migrated. Do not delete or move a legacy file until its replacement, imports, tests, data migration, and route behaviour have been verified.

### Target browser-service structure

```text
browser-service/
  server.mjs             # stable Render entry point; delegates to app bootstrap
  contracts/
    browser-api.openapi.yaml
    error-codes.json
  src/
    app/                 # service composition
    config/              # startup validation and typed configuration
    http/                # routing, request parsing, CORS, response helpers
    auth/                # Supabase JWT verification and identity
    registry/            # durable user-owned session repository
    sessions/            # session state machine, leases and recovery
    provider/
      hyperbrowser/      # provider API adapter; secret remains server-side
    browser/             # Playwright/CDP connection and browser operations
    policy/              # URL, action and approval policy
    transfers/           # bounded upload/download handling
    limits/              # rate limits and resource ceilings
    observability/       # request IDs, structured redacted logs and metrics
  test/
    unit/
    contract/
    integration/
```

The service entry point, package root, Render root directory and `npm run start` command remain stable. Existing backend modules/tests are migrated into this structure in small, tested increments.

### Root files and platform directories retained

```text
package.json
package-lock.json
vite.config.ts
tsconfig*.json
capacitor.config.ts
index.html
public/
android/
scripts/
supabase/migrations/
browser-service/
src/
```

Keep the existing Vercel and Render project settings. There is currently no repository `vercel.json` or `render.yaml`; do not invent or add deployment configuration unless a verified requirement makes it necessary.

## 4. Architectural boundaries

### Frontend
- Local-first domain writes go through explicit repositories/use cases; components do not write directly to IndexedDB or Supabase.
- Dexie is the local persistence layer. Zustand is the UI/application state layer, not a second database.
- Supabase sync remains an outbox-driven adapter and must not be required for core offline workflows.
- AI provider calls, conversation persistence, orchestration, tool definitions, approval handling and UI are separate modules.
- Browser-service access goes through one typed client that implements the shared HTTP contract.
- Groq remains user-supplied BYOK for the first rebuild release. Preserve the existing key migration; centralize access through the key service. A shared server-side AI proxy is a separate owner decision, not a silent rewrite change.

### Backend
- HTTP handlers are thin and call services.
- Authentication, project pinning, ownership checks and policy checks occur server-side before provider actions.
- Supabase browser-session registry access uses the authenticated user's JWT and the public/anon key. Do not introduce a service-role key into the request path.
- Hyperbrowser credentials exist only in the Render service environment.
- Session state is explicit and durable. Process-local maps may be caches, never the sole source of ownership or lifecycle truth.
- The first release retains the current single Render instance topology, but recovery after process restart must be a designed and tested path.
- Provider-wide session listing must never be used for broad cleanup. Only act on exact session IDs owned by the authenticated user in the durable registry.

## 5. Shared browser API contract

The frontend and backend must implement the same contract in `rebuild/contracts/browser-api.md` and the OpenAPI document under `browser-service/contracts/`.

Keep the existing endpoint paths and successful response shapes during the rebuild. Add stable error codes and optional fields without breaking the current string-valued `error` field. In particular, preserve `403 + code=PROJECT_NOT_SUPPORTED`.

The frontend may use a mock adapter while Arena implements the real service. Neither team may independently invent request or response fields.

## 6. Parallel work model

The work is parallel, not a sequence in which one team waits for the other.

- **Arena — backend:** owns `browser-service/**`, backend tests, and additive Supabase migration files. It consumes the agreed API contract.
- **Gemini — frontend:** owns `src/**`, frontend tests, and frontend-specific support code. It consumes the same API contract and can use a mock browser-service adapter.
- **ChatGPT — architecture/integration:** owns this blueprint and the shared contract on the integration branch; reviews both implementations, resolves interface conflicts, integrates and runs cross-stack verification.
- **Owner:** approves scope changes and final integration/release actions.

No overlapping edits to shared root configuration, deployment settings, or shared contract files. If an agent needs a shared-file change, it must propose the exact diff and rationale for integration review first.

Each agent must work on its assigned branch, commit coherent modules, and report:
- base SHA and resulting commit SHA;
- changed files and why;
- tests run and exact results;
- known gaps and unverified assumptions;
- migration and rollback notes;
- confirmation that no production deploy, SQL, secrets, or environment settings were touched.

## 7. Build order inside each parallel workstream

### Arena backend sequence
1. Service configuration and startup validation.
2. HTTP primitives, request IDs, error mapping and logs.
3. Authentication and approved-project pin.
4. Durable registry repository and state-machine contracts.
5. Provider adapter and bounded network requests.
6. Session lifecycle, recovery and idempotent stop.
7. Browser operations and server-enforced approvals.
8. URL/navigation policy and SSRF controls.
9. Upload/download limits and streaming-compatible transfer path.
10. Rate limits, health/readiness and deployment compatibility.

### Gemini frontend sequence
1. Shared types, app bootstrap, routing and Error Boundaries.
2. Local database/repository layer and migration harness.
3. Domain entities and use cases for sprint records.
4. Authentication and account/project-scoped local state.
5. Sync/outbox and backup compatibility.
6. Shared UI primitives and application shell.
7. Existing feature screens and navigation.
8. AI provider, chat persistence and streaming.
9. AI runner, tool registry and approval flow.
10. Browser workspace/client, settings, PWA and Capacitor integration.

Each team may work on independent modules concurrently within its own branch. Integration order is dependency-aware; it does not prevent parallel implementation.

## 8. Data and migration safety

- Treat the current Dexie database (`sprint-command`) and its existing versioned stores as production user data. Use additive Dexie version upgrades and verify upgrade paths from the current version.
- Preserve legacy localStorage keys, including `sc.ai.messages`, `sc.supabase.url`, `sc.supabase.key`, and `sc.supabase.uid`, until an idempotent migration has copied and verified their contents.
- Preserve current chat export/import and evidence-blob backup semantics. Add round-trip tests for old and new backup formats.
- Namespace browser preferences and workspace-file data by the effective Supabase project and user. Never delete another account's local data during sign-out or account switching.
- Supabase schema changes must be additive, RLS-preserving migrations. Do not rerun the legacy `supabase/schema.sql` against production.
- No production migration is applied as part of agent work.

## 9. Security and reliability acceptance criteria

The rebuild is not complete until:
- Markdown rendering rejects unsafe URL schemes, malformed encodings and credential-bearing URLs while preserving visible text.
- React render failures are contained; unknown routes have an explicit fallback.
- Browser requests have bounded timeouts; writes are never automatically retried.
- Session recovery after service restart is tested; cross-user access remains 404/denied.
- Browser approval is enforced by the server with a short-lived, single-use token bound to the intended action and target. A client-supplied boolean such as `approved: true` is not sufficient.
- `click_at` cannot bypass approval when a DOM target cannot be identified; such cases require manual user control or an explicit safe decision.
- Error codes/statuses distinguish invalid input, auth, project/origin rejection, not found, state conflicts, policy blocks, limits, upstream failures, configuration and timeouts.
- Downloads are size-bounded before materializing large payloads. Prefer an additive streaming endpoint while preserving the old JSON/base64 endpoint for compatibility.
- Startup validates required environment variables. Liveness and readiness are distinct; retain the existing `/health` liveness path for Render compatibility.
- Logs are structured and redact access tokens, API keys, page contents and downloaded file contents.
- RLS is tested with at least two distinct users against a real local Postgres/Supabase test environment, not only mocked HTTP.
- All local migrations and backups are tested without deleting user data.

## 10. Verification gates

### Frontend gates
- Existing plan verification still passes.
- All legacy regression tests are retained or replaced with equivalent coverage.
- TypeScript check passes.
- Production Vite build passes.
- PWA manifest, service-worker registration and precache are verified.
- All 11 routes render; offline-critical workflows continue to work.
- Desktop and mobile-browser smoke tests cover login, local records, backup/restore, AI chat and browser workspace. Native Android device testing is out of scope.

### Backend gates
- Unit and contract tests pass.
- Fake-provider HTTP integration covers auth, project pin, owner isolation, lifecycle, restart recovery, policy and transfer limits.
- Local database integration proves RLS isolation between two users.
- Browser-service installs reproducibly from its lockfile.
- Startup/readiness tests cover missing and malformed configuration.
- Render root directory, build command, start command and required environment-variable names remain compatible.

### Integrated gates
- Frontend and backend contract tests pass together.
- Full root test suite, TypeScript check, production build and web-build verification pass.
- PWA and website build checks pass. Native Android builds are not a release gate.
- No feature or data regression is accepted merely because the new code compiles.
- Deployment configuration and required production variables are checked before release.
- Final commit is applied to the existing Arena branch only after owner approval.

## 11. Release flow

1. Develop on the two isolated agent branches.
2. Integrate reviewed commits into `rebuild/v2-integration`.
3. Run all frontend, backend, database, PWA, Android and cross-stack tests.
4. Audit the final diff against the protected source commit and verify no secrets or destructive migrations.
5. Confirm Render's `BROWSER_SUPABASE_URL` is configured before deploying code that requires it, and verify Vercel's production branch/build settings.
6. Obtain the owner's explicit approval to update `arena/cf12a188-sprint-1-9-0`.
7. Push/fast-forward the tested integration to the existing Arena branch. Only then should the existing Vercel/Render deployment integrations pick up the release.
8. Verify both deployments and smoke-test the live application. Roll back by restoring the previous known-good Arena commit if release verification fails.

## 12. Source-of-truth note

The Gemini frontend discovery and Arena backend audit both relate to the repository at `22b77a5`. Gemini also explicitly checked the transition from `41b4d4d` to `22b77a5`: the only frontend change was the project-pin-specific 403 handling in `src/lib/browserService.ts`. This behavior is part of the required compatibility contract.
