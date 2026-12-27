# Parallel Rebuild Workstreams

> **Current delivery scope (owner clarification): website/PWA only. Native Android APK builds and physical-device/WebView checks are out of scope for this delivery. Keep existing Android project files intact; do not make them release gates.**

## Branches created from the protected baseline

All three branches were created from the exact current Arena head:

`22b77a5ebe45ad173a913379c380f155860e289a`

- Integration: `rebuild/v2-integration`
- Gemini frontend: `rebuild/v2-frontend-gemini`
- Arena backend: `rebuild/v2-backend-arena`

Protected source/release branch (do not develop directly here):

`arena/cf12a188-sprint-1-9-0`

## Gemini — frontend workstream

Work only on `rebuild/v2-frontend-gemini`.

Own:
- `src/**` (frontend application, domain, UI and client state);
- frontend-specific tests and fixtures under `scripts/**` or frontend test folders;
- frontend-specific documentation needed by the implementation.

Do not change:
- `browser-service/**`;
- `supabase/migrations/**`;
- Render/Vercel/production settings;
- shared root package/build/Capacitor configuration without first proposing the exact change for integration review;
- the protected Arena branch.

Implement against the shared browser API contract. Use a mock adapter for backend work not yet integrated. Preserve all current screens, routes, local-first behaviour, 84-day plan and website/PWA functionality. Native Android packaging is retained but out of scope for this delivery. Add explicit local-data migration and backup round-trip tests.

## Arena — backend workstream

Work only on `rebuild/v2-backend-arena`.

Own:
- `browser-service/**`;
- additive SQL migrations under the existing Supabase migrations location;
- backend unit, contract, HTTP and database integration tests;
- backend-specific documentation.

Do not change:
- `src/**`;
- frontend root dependencies/build setup unless proposing the exact shared change for review;
- Render/Vercel production configuration or live environment variables;
- live Supabase schema;
- the protected Arena branch.

Implement the shared API contract, keep endpoint paths and success shapes compatible, add structured error codes without removing the legacy string `error`, and test server-side approvals, session restart recovery, owner isolation and RLS.

## ChatGPT — architecture and integration

- Maintain the shared blueprint and browser API contract on `rebuild/v2-integration`.
- Review each agent's commits and diffs against the shared contract.
- Keep root-level shared configuration changes coordinated.
- Integrate only reviewed, tested commits.
- Run cross-stack contract tests, full regression, TypeScript, production build, PWA/Android checks and security review.
- Never push the protected Arena branch without the owner's final approval.

## Parallel execution rules

1. Both teams can implement concurrently after fetching the shared blueprint and API contract.
2. Neither team waits for the other to finish its entire workstream.
3. Each team uses its own branch and isolated worktree/clone. Never force-push or change the other team's branch.
4. If a change needs a file owned by the other team, implement against an interface/mock and submit a short contract-change request. Do not edit that file.
5. Avoid long-lived branches drifting from the integration baseline. Rebase/merge the integration contract commit before implementation begins; after that, coordinate any contract change explicitly.
6. Commit complete, testable modules rather than one enormous end-of-project patch.
7. Include the base SHA, commit SHA, changed files, test commands/results, limitations and data/deployment impact in every handoff.
8. No production deploy, live SQL, secret handling, environment-variable changes, or Arena-branch push during development.

## Required handoff format

```text
WORKSTREAM:
AGENT:
BASE SHA:
DELIVERY BRANCH:
IMPLEMENTATION COMMIT:
SUMMARY:
FILES CHANGED:
CONTRACTS IMPLEMENTED:
TEST COMMANDS:
TEST RESULTS:
DATA MIGRATION:
SECURITY NOTES:
UNVERIFIED / BLOCKED:
CONFIRMATION: no production deploy, live SQL, environment changes, or protected-branch writes
```
