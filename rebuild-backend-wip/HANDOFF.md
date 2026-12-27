# Backend rebuild holding folder

Browser-service v2 backend, kept inside this folder on `arena/cf12a188-sprint-1-9-0`.
**Nothing here is deployed.** The Render service still runs the legacy `browser-service/` at the repository root. This folder is not wired to Render, not wired to the root `npm test`, and not integrated with the frontend or any integration branch.

## Where things are

- Spec copies: `spec/` (blueprint, decisions, workstreams, and the browser API contract copied from commit `0caaac1`).
- Implementation: `browser-service/`. Its `README.md` is the authoritative description of routes, configuration, limits, timeouts, DNS protections, rate limiting, test suites and known risks.
- Legacy behaviour comparison, action by action: `browser-service/PARITY.md`.
- Database RLS tests: `browser-service/test/db/`, run separately against a local Postgres 18 cluster.
- Machine-readable contracts: `browser-service/contracts/` (OpenAPI JSON and error codes).

## Status

- Service API surface is implemented.
- Verified by fakes and by local Postgres RLS tests only. See the README's "Not tested" section.
- Security hardening from the review is in place: literal-IP classification covers every special-purpose range, navigation checks DNS, backend downloads pin the validated address, the raw download route streams with a 25 MB byte cap enforced while reading, rate limits apply per user (process-local), ownership is checked on every session route, and configuration cannot raise the 25 MB transfer limit.

## Open items

1. **Remote-browser DNS (not closed by this service).** The provider resolves navigation DNS itself. A backend check cannot pin that socket. The provider's egress policy must be confirmed (README "DNS protections"). External dependency.
2. **Live verification (not done).** Hyperbrowser, Playwright/CDP and Supabase have not been exercised. Staging checks are in the README, to be run only with a test project and owner approval.
3. **Repeated provider stop after restart.** The provider's response to stopping an already-stopped session is unverified (README "Known risks").
4. **Download size shape.** When the archive size cannot be measured, the list returns `size: null` and `tooLarge: null`. The contract types these as number and boolean. Needs owner approval. The OpenAPI file already allows null.
5. **Single instance.** Sessions, approval tokens, stop markers and rate counters are in memory.
6. **Root wiring.** Root `npm test` does not run this folder. Wiring needs a root `package.json` change, which needs owner review.
7. **Documentation of canonical contract.** Proposed contract clarifications (not edited in the canonical file): `/health/ready` is additive; `POST /upload` returns `fileName` in addition to `page`; the download list shape for an unmeasured size.

## Approvals needed before any further step

- Switch Render from the legacy `browser-service/` to this rebuild.
- Root `package.json` change to run these tests in root `npm test`.
- Production environment changes (`BROWSER_SUPABASE_URL`, `HYPERBROWSER_API_KEY`, `BROWSER_WORKSPACE_ORIGINS`, `BROWSER_RATE_*`, and the transfer-limit variables).
- Any live verification against Hyperbrowser or Supabase, including the staging checks.
- Any new migration, PR, merge, or push to a protected branch.
- The download-size shape change in item 4 above.
