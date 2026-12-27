# Backend rebuild holding folder

Browser-service v2 backend, kept inside this folder on `arena/cf12a188-sprint-1-9-0`.
**Nothing here is deployed.** The Render service still runs the legacy `browser-service/` at the repository root. This WIP folder is now included in `rebuild/v2-integration` (merge commit `bc52e25e8b0e52db2bd7ea2f3d9c3c9eeda66c7b`) alongside the website rebuild. It remains unwired to Render. The root `npm test` covers the website; dedicated integration CI jobs run the backend service and RLS suites.

## Where things are

- Spec copies: `spec/` (blueprint, decisions, workstreams, and the browser API contract copied from commit `0caaac1`).
- Implementation: `browser-service/`. Its `README.md` is the authoritative description of routes, configuration, limits, timeouts, DNS protections, rate limiting, test suites and known risks.
- Legacy behaviour comparison, action by action: `browser-service/PARITY.md`.
- Database RLS tests: `browser-service/test/db/`, run separately against a local Postgres 18 cluster.
- Machine-readable contracts: `browser-service/contracts/` (OpenAPI JSON and error codes).

## Status

- Service API surface is implemented and included in the integration candidate.
- The backend service and local Postgres RLS suites are configured as separate integration CI jobs; live provider/Supabase behaviour remains unverified. See the README's "Not tested" section.
- Security hardening from the review is in place: literal-IP classification covers every special-purpose range, navigation checks DNS, backend downloads pin the validated address, the raw download route streams with a 25 MB byte cap enforced while reading, rate limits apply per user (process-local), ownership is checked on every session route, and configuration cannot raise the 25 MB transfer limit.

## Open items

1. **Remote-browser DNS (not closed by this service).** The provider resolves navigation DNS itself. A backend check cannot pin that socket. The provider's egress policy must be confirmed (README "DNS protections"). External dependency.
2. **Live verification (not done).** Hyperbrowser, Playwright/CDP and Supabase have not been exercised. Staging checks are in the README, to be run only with a test project and owner approval.
3. **Repeated provider stop after restart.** The provider's response to stopping an already-stopped session is unverified (README "Known risks").
4. **Download size shape.** Resolved: the website's canonical contract and the backend's copied spec now define `size` and `tooLarge` as nullable when the upstream cannot provide a measured size. The OpenAPI schema matches.
5. **Single instance.** Sessions, approval tokens, stop markers and rate counters are in memory.
6. **Test invocation.** Root `npm test` does not run this WIP folder. The integration workflow runs the backend service and RLS suites in separate jobs; no root package change is required for that.
7. **Additive API fields/routes.** `/health/ready` and `fileName` on upload remain documented additive behaviour. The unmeasured download-size shape is now part of the canonical and copied API contracts.

## Approvals needed before any further step

- Switch Render from the legacy `browser-service/` to this rebuild.
- Root `package.json` change to run these tests in root `npm test`.
- Production environment changes (`BROWSER_SUPABASE_URL`, `HYPERBROWSER_API_KEY`, `BROWSER_WORKSPACE_ORIGINS`, `BROWSER_RATE_*`, and the transfer-limit variables).
- Any live verification against Hyperbrowser or Supabase, including the staging checks.
- Any new migration, PR, merge, or push to a protected branch.
