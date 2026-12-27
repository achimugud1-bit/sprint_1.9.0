# Rebuild Decisions and Constraints

This file records decisions to prevent Gemini and Arena from making conflicting assumptions. Changes require an explicit note in the integration branch.

## Decisions fixed for the first rebuild release

| Topic | Decision |
|---|---|
| Repository | Keep `achimugud1-bit/sprint_1.9.0`; no replacement repository |
| Protected branch | `arena/cf12a188-sprint-1-9-0`; do not develop directly on it |
| Baseline | `22b77a5ebe45ad173a913379c380f155860e289a` |
| Frontend hosting layout | Keep Vite app at repository root |
| Browser-service hosting layout | Keep `browser-service/` as Render root |
| API compatibility | Preserve existing HTTP paths and success payloads; extend errors additively |
| Supabase | Same approved project; preserve `BROWSER_SUPABASE_URL` pin and user-JWT + public-key access |
| Hyperbrowser | Keep current shared service credential on Render and per-user saved browser profiles; do not enumerate provider sessions for broad cleanup |
| Render topology | One instance for the first release; design/test restart recovery. Do not claim multi-instance support |
| Browser approvals | Server-enforced, one-time, short-lived tokens bound to user/session/action/target |
| Browser write retries | Never automatically retry non-idempotent browser writes |
| Browser permissions | “Always allow” remains session-memory-only for the initial release |
| Groq | Preserve user-supplied BYOK and current key migration for compatibility; centralize access. A shared server-side proxy is not part of this rebuild unless separately approved |
| Local data | Additive migration only; preserve existing records, chats, evidence, keys/config migration and backup import |
| Supabase migrations | Additive only; RLS remains enabled; no production SQL during implementation |
| Downloads | Keep legacy JSON/base64 endpoint; add streaming route compatibly rather than breaking existing clients |
| Dependencies | Pin reproducible installs and commit lockfiles. Do not perform a blind major-version upgrade; test required upgrades as a separate reviewed change |
| Runtime | Keep current supported Node compatibility until the service is explicitly tested on the chosen pinned major |
| CI/deploy | Preserve existing project wiring; broaden CI only after test commands are established and reviewed |

## Items requiring owner approval before final release

1. Any production environment-variable change, especially confirming `BROWSER_SUPABASE_URL` is configured on Render.
2. Any production SQL migration.
3. Any Vercel or Render project setting change.
4. Any destructive database/local-data migration or removal of legacy import paths.
5. Any change to API endpoint paths or a breaking response contract.
6. Any move from the existing BYOK Groq architecture to a server-side proxy.
7. Any switch to multi-instance Render deployment or a different Hyperbrowser account model.
8. Any push/merge to `arena/cf12a188-sprint-1-9-0`.

## Known release preflight

The WP1 code requires Render's `BROWSER_SUPABASE_URL` to be configured before the corresponding browser-service deployment. Earlier checks found it was not yet configured. Verify this in Render and obtain approval before setting it. The frontend's effective runtime Supabase URL (device-saved setting takes precedence over Vite build defaults) must match the pinned project.

Vercel's production branch/build settings must also be verified before the final push; the repository's GitHub default branch is `main`, which is not the active Arena working branch. Do not infer Vercel's production branch from GitHub's default branch.
