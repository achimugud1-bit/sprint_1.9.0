# Backend rebuild holding folder

Browser-service v2 backend, kept inside this folder on `arena/cf12a188-sprint-1-9-0`.
Nothing here is deployed. The Render service still runs the legacy `browser-service/`.

- Spec copies: `spec/` (blueprint, decisions, workstreams, browser API contract).
- Implementation: `browser-service/` (see its README for run, test, config, routes, and limitations).
- Database tests: `browser-service/test/db/`, run separately against a local Postgres.
- Contracts: `browser-service/contracts/` (OpenAPI JSON and error codes).

Status: the service API surface is implemented and tested against fakes and local Postgres.
Still open: real provider/browser verification, root `npm test` wiring (root `package.json` change), and owner review before any move out of this folder.
