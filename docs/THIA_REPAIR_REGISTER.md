# THIA Repair Register

Cumulative list of minor, manageable, non-blocking issues found during the phased work. Nothing here is repaired in the phase that
finds it. Each item is reviewed at the start of a later phase that touches its area.

Status key: **Open** = not started. **Deferred** = accepted for now, with a reason. **Partly addressed** = a later phase changed part of it.

Restoration note: the Phase 1 register was kept outside the repository and was lost when the sandbox was reset. RR-01 to RR-15
were restored from the Phase 1 record. RR-02 was corrected on restoration, because backups do include chat text and attachment bytes.

## Phase 1 (research and privacy foundations, image budget, browser context)

| ID | Area | Issue | Found in | Status |
|----|------|-------|----------|--------|
| RR-01 | Privacy | The Groq key sits in `localStorage` (`sc.groq.key`), so any script running in the app's origin can read it. Settings now states where it is stored and sent. A stronger custody model belongs to the credential-gateway phase. | Phase 1 privacy review | Resolved in Phase 5: the key is no longer kept in the browser. It is encrypted on the server per account (RR-51). Evidence: `browser-service/ai-slots.test.mjs`, `scripts/test-privacy-copy.mjs`, `scripts/test-ai-slots.mjs` |
| RR-02 | Privacy | Backups include AI chat text and attachment file bytes (base64), per `backupFormat.ts`. Settings does not say so; the only backup statement is that the Groq key is left out. | Phase 1 privacy review | Open |
| RR-03 | Privacy | Groq's data-retention and training terms were not checked against official documentation. Settings says what is sent, but makes no claim about retention. | Phase 1 privacy review | Open (verify provider terms) |
| RR-04 | Research | Web search sources (citations) are not captured or shown separately for the built-in search. | Phase 0 code review | Partly addressed in Phase 2 (independent research records its sources; built-in search still does not) |
| RR-05 | Research | Groq citation markers may reach the user raw. Not verified in a live reply. | Phase 0 hypothesis H2 | Open (verify) |
| RR-06 | Images | Qwen 3.8 is a Groq preview model. Its image-error response shape is not verified against a live error. | Phase 0 hypothesis H3 | Open (verify) |
| RR-07 | Images | When a reply exceeds the image limit, the oldest image is left out and the user is told, but the user cannot choose which image to keep. | Phase 1 image budget | Deferred (UX choice) |
| RR-08 | Browser | The read-only browser session route was tested with mocks and a real browser, but not end to end against a live Hyperbrowser session. | Phase 1 Task 1 | Open (live verification) |
| RR-09 | Browser | After a reload, the page text is empty until the next inspection; controls appear only if the service still holds the last inspection for the same address. | Phase 1 Task 1 | Deferred (by design) |
| RR-10 | Browser | Tab listing is read-only. Thiã acts only on the active tab; no tab switching. | Phase 1 Task 1 | Deferred (scope) |
| RR-11 | Browser | Dialog detection covers standard dialog markup only (`role=dialog`, `alertdialog`, `dialog[open]`, `aria-modal`). Non-ARIA overlays are not reported. | Phase 0 code review | Open |
| RR-12 | Browser | The browser service has no committed lockfile, so `npm ci` in `browser-service` fails. `npm install` works, and its lockfile is not committed. | Phase 1 setup | Open |
| RR-13 | Documents | Scanned PDFs have no OCR; their text is empty. | Phase 0 code review | Open |
| RR-14 | Deployment | The browser service must be redeployed for the read-only session route to reach users. The web app needs a Vercel production build. Neither was deployed in Phase 1. | Phase 1 Task 1 | Open (deployment owner decision) |
| RR-15 | Prompt | The model is still told "The hosted browser is not open" in the no-session case. This is correct, but the wording was not reviewed against live replies. | Phase 1 follow-up | Open (review) |

## Phase 2 (independent research, deep research, sources, citations, continuity)

| ID | Area | Issue | Found in | Status |
|----|------|-------|----------|--------|
| RR-16 | Research | The built-in search fallback (used by text models when independent research is off or unavailable) returns no source list, so its citations are neither recorded nor checked. | Phase 2 | Open |
| RR-17 | Research | Research provider calls are bounded by timeouts (25 s search, 40 s read), but a call in flight is not cancelled when the user stops the reply. | Phase 2 | Open |
| RR-18 | Research | Code checks that each citation id exists and was recorded. It does not check that the cited source supports the sentence. Claim support depends on the model. | Phase 2 | Open |
| RR-19 | Research | Source reliability is handled by prompt guidance only. There is no domain or quality scoring. | Phase 2 | Deferred (no quality model yet) |
| RR-20 | Research | Tavily plan limits, pricing, and quota were not verified against official pricing pages. Only the API reference was fetched. | Phase 2 | Open (verify before enabling for users) |
| RR-21 | Privacy | Tavily's data retention and training terms were not verified. Settings now says search queries and page addresses go to Tavily. | Phase 2 | Open (verify provider terms) |
| RR-22 | Research | The read route accepts any valid https address from a signed-in caller. The app only asks for listed sources, but the service does not enforce that. | Phase 2 | Open |
| RR-23 | Research | The research chips, the Sources list under replies, and the "not used" notice have been tested as logic and source text, not checked in a live browser UI. | Phase 2 | Open (UI check) |
| RR-24 | Research | Research status costs one request per reply (cached for 60 s). A signed-out text-model user silently gets built-in search, with no source list. | Phase 2 | Deferred (by design, documented) |
| RR-25 | Deployment | The browser service needs `TAVILY_API_KEY` set and must be redeployed before research works for users. Until then research reports "not set up". | Phase 2 | Open (deployment owner) |
| RR-26 | Research | Sources saved on each reply can grow (up to 30 per chat) and sync with chats. Excerpts are capped at 400 characters. | Phase 2 | Deferred (size is bounded) |
| RR-27 | Security | `RenderMd` turned any `[text](url)` in a reply into a link with no scheme check. Phase 2 restricted clickable links to http(s). Recorded here because the change touches reply rendering. | Phase 2 | Partly addressed (only http(s) links are clickable; the renderer is not otherwise reviewed) |

## Phase 3 (request understanding, investigation, planning, plan continuity)

| ID | Area | Issue | Found in | Status |
|----|------|-------|----------|--------|
| RR-28 | Planning | A plan is approved only by the Approve button. A typed "yes" does not approve a plan, so the user must press the button. | Phase 3 | Open (by design; confirm with owner) |
| RR-29 | Planning | While a plan is active, an unrelated new request is still answered under that plan's context. The user must press Stop plan first. | Phase 3 | Open (UX) |
| RR-30 | Planning | Evidence matching checks that the quoted text appears in a result from this chat. It does not check that the result supports the step. | Phase 3 | Open (same limit as RR-18) |
| RR-31 | Planning | Complexity and missing details come from the classifier model. A request judged "simple" skips planning. Write and browser approvals still apply to each change. | Phase 3 | Open (model judgement) |
| RR-32 | Planning | Two plan systems now exist: the browser progress ledger (`browser_set_plan`) and the task plan. Their wording and storage are separate. | Phase 3 | Open (consolidate later) |
| RR-33 | Planning | Planning runs even when AI control is off. The plan can be read and approved, but app changes stay blocked until control is turned on. | Phase 3 | Open (review wording) |
| RR-34 | Planning | `awaitingPlanFrom` is used only by tests. | Phase 3 | Open (cleanup) |
| RR-35 | UI | The plan card (approve, request changes, reject, stop, progress) has been tested as logic and runner behaviour, not checked in a live browser. | Phase 3 | Open (UI check) |
| RR-36 | Planning | A superseded or rejected plan stays visible in the chat with its status. There is no collapse or clear action. | Phase 3 | Deferred (by design) |
| RR-37 | Prompt | The classifier prompt now asks for `complexity` and `missing`. Replies with any other key are treated as malformed, so a model that adds keys loses planning and falls back to the old mode-only reading. | Phase 3 | Open (watch in use) |

## Phase 4 (persistent memory)

| ID | Area | Issue | Found in | Status |
|----|------|-------|----------|--------|
| RR-38 | Memory | Memory is saved on each device only. It does not sync between devices or to the Supabase account. No memory table or sync function was added. | Phase 4 | Open (decision: sync design and owner approval) |
| RR-39 | Memory | Memory is not included in backups or restores, and the backup format was not changed. | Phase 4 | Open |
| RR-40 | Memory | Each reply checks the signed-in session before reading memory, which adds one authentication request. If the check fails, memory is reported as unavailable for that reply. | Phase 4 | Open (performance and offline behaviour) |
| RR-41 | Memory | Two open tabs can overwrite each other's memory changes, because each change reads, changes and writes the whole store with no lock. | Phase 4 | Open |
| RR-42 | Memory | Corrections phrased without “that's wrong”, “correct the memory” or “forget” are not offered as a correction. A new “remember” with the same label updates the entry instead. | Phase 4 | Open (wording) |
| RR-43 | Memory | Explicit-intent checks use fixed phrases. Wording outside them does not save anything (a safe failure), and some phrases may match a message that was not a request. | Phase 4 | Open (review with real use) |
| RR-44 | Privacy | The sensitive-data filter refuses credential-like text and numbers with nine or more digits. Health, identity, address and other personal details are not filtered. | Phase 4 | Open (owner decision on sensitive categories) |
| RR-45 | Memory | Sources cited in each research reply are saved to memory automatically, not only when the user asks. Storage is capped at 300 entries. | Phase 4 | Deferred (owner to confirm the default) |
| RR-46 | Privacy | Memory that matches a request is sent to Groq in the system prompt. Groq's retention terms are still unverified (RR-03). | Phase 4 | Open |
| RR-47 | Memory | The Settings memory panel (edit, delete, add, clear, toggle) was tested as logic, not checked in a live browser. | Phase 4 | Open (UI check) |
| RR-48 | Security | Memory is stored in browser storage without encryption, like other app data. Separation between accounts and the device depends on the signed-in session. | Phase 4 | Open (same as RR-01) |
| RR-49 | Memory | Projects exist only when the user names them. The app has no project list, so a project name typed differently creates a separate project. | Phase 4 | Open |
| RR-50 | Memory | Task memory is updated from the chat that holds the plan. Progress made in another chat or device is not reflected. | Phase 4 | Open |

## Phase 5 (AI provider keys and slots)

| ID | Area | Issue | Found in | Status |
|----|------|-------|----------|--------|
| RR-51 | Security | Keys are encrypted (AES-256-GCM) on the browser service with one server key (`AI_CREDENTIAL_KEY`). Each ciphertext is bound to its user and slot. The browser keeps only the masked suffix. There is no key versioning or rotation yet, so a leaked server key exposes every saved key. | Phase 5 | Open (rotation design) |
| RR-52 | Setup | `AI_CREDENTIAL_KEY` is not set in any deployment by this change. Without it, saving and chatting with a key fail closed, by design. | Phase 5 | Open (deploy step) |
| RR-53 | Setup | `supabase/ai-provider-slots.sql` is not applied to any project by this change. Until it is, slot saves fail with a storage error. | Phase 5 | Open (deploy step) |
| RR-54 | Scope | Only Groq has a tested adapter. Slots 2 to 4 can hold Groq keys, but the app uses one slot for chat (the lowest-numbered Groq slot). No other provider is offered, and no other provider is claimed as supported. | Phase 5 | Open (later phases) |
| RR-55 | Access | AI chat and automatic guide arrangement now need a signed-in account, because the key is held per account. A signed-out user with a saved browser key sees the sign-in message until they sign in. | Phase 5 | Open (product decision) |
| RR-56 | Migration | The old browser key moves to the account only when AI chat or Settings opens while signed in. If there is no free slot or the save fails, the browser copy is kept and the user is told. Nothing is deleted before the server confirms the masked suffix. | Phase 5 | Open (watch in use) |
| RR-57 | Testing | The Settings slot UI and the live Supabase, browser-service and Groq round trip were not run in a live browser or against real accounts. Tests use fakes for auth, the table (with row-level security emulated) and Groq. | Phase 5 | Open (live check) |
| RR-58 | Testing | The chat proxy adds no per-user rate limit or usage tracking (Phase 6 scope). Each user is limited only by their own key provider limits. | Phase 5 | Open (Phase 6) |
| RR-59 | Privacy | Groq retention terms are still unverified (RR-03). The browser service is now a second place that handles the key and request content, so it needs the same review. | Phase 5 | Open (RR-03) |
| RR-60 | Security | Redaction in upstream error text replaces only the exact key string. Other echoes from the provider are not filtered. | Phase 5 | Open |
| RR-61 | Code | `setGroqRouteForTesting` is a test seam in `src/lib/aiSlots.ts`. It is exported in the app bundle, but the app never calls it. | Phase 5 | Open (low) |
| RR-62 | Model | Model IDs come from the existing app constants and Groq documentation. Live calls to the models were not made in this phase. | Phase 5 | Open (live check) |
| RR-63 | Limits | Usage rows are written after each reply, on a best-effort basis. If a write fails, that request is not counted, so a daily limit can be passed by the uncounted requests. Limits are not a hard guarantee. | Phase 6 | Open (watch in use) |
| RR-64 | Limits | The daily usage read is capped at 5000 rows (`USAGE_ROW_LIMIT`). Above that, the day's request and cost totals stop growing, so limits above about 5000 requests a day are not enforced accurately. | Phase 6 | Open (fix before high limits) |
| RR-65 | Limits | The cost limit uses the estimate from finished replies only. A running stream's cost is added when it ends, so several concurrent requests can pass a cost limit together. Request limits do count running requests. | Phase 6 | Open |
| RR-66 | Security | The owner row-level security policy on `ai_usage_events` and `ai_usage_limits` is `for all`. A signed-in user can edit or delete their own usage rows and limits with their own token. Limits are a personal budget aid, not a security control. | Phase 6 | Open (product decision) |
| RR-67 | Cost | Cost estimates use list prices hard-coded in `ai-routing.mjs`, for the two Groq models only. Prices are not re-checked against the provider and can go out of date. Estimates are not bills. | Phase 6 | Open (price review) |
| RR-68 | Routing | Cooldowns and in-flight counts are held in process memory. A service restart clears them, so a rate-limited provider can be tried again early after a restart. | Phase 6 | Open |
| RR-69 | Scope | Only Groq has an adapter, so the app has no second provider to fail over to. The fallback path is tested only with an injected test fixture (`other`). Same-request fallback is not live. | Phase 6 | Open (later phase) |
| RR-70 | Testing | Vision (qwen3.8-27b) and browser-search routing were tested with fakes only. No live model calls were made in this phase. | Phase 6 | Open (live check) |
| RR-71 | Testing | Token counts are read from `x_groq.usage` or top-level `usage` in the stream. No live Groq stream was checked in this phase. The service does not send `stream_options`, so if Groq reports usage only when asked, token counts show as unreported. | Phase 6 | Open (live check) |
| RR-72 | Setup | `supabase/ai-usage.sql` is not applied. Until it is, usage writes fail silently and daily limits cannot be saved. | Phase 6 | Open (deploy step) |
| RR-73 | Testing | The Settings usage panel was type-checked and built, but not checked in a live browser against real usage data. | Phase 6 | Open (live check) |
| RR-74 | Privacy | Usage rows keep the model name, outcome and token counts with no retention limit. Prompt text and keys are not stored in them. | Phase 6 | Open |
| RR-75 | Security | The browser service takes the Supabase project URL from the caller's `x-supabase-project` header and sends the caller's own access token and anon key to that host to verify the session. Any caller with a valid session can make the service send requests to any https host. No other user's token or any Groq key is exposed, but the project should be checked against an allowlist. | Phase 5 | Open (before wider use) |
| RR-76 | Setup | The deployed Render browser service was not checked from this environment. Its deployed commit, `AI_CREDENTIAL_KEY` and `BROWSER_WORKSPACE_ORIGINS` cannot be read here. The service must be redeployed from this branch for the new storage error messages and the no-false-success fix to take effect. | Phase 5 | Open (manual deploy check) |
| RR-77 | Testing | No live signed-in run of Settings was done: no test account was used and no account was created in production auth. Save, reload, edit, delete and the masked display are verified by tests and by database checks only. | Phase 5 | Open (manual acceptance) |
| RR-78 | Scope | Settings has no Groq connection-test action. A chat request is the only live check, so the connection-test acceptance item is not covered by a separate test. | Phase 5 | Open (decision) |
| RR-79 | Code | After a successful save, the list is refreshed. If that refresh fails, Settings shows an error for a save that was stored. This was not changed in the credential correction. | Phase 5 | Open (low) |
| RR-80 | Setup | The Phase 5 SQL (`supabase/ai-provider-slots.sql`) was missing from project `zkvdlbcjytvehiteqklg` until the credential correction applied it as migration `phase5_ai_provider_slots`. RR-53 is left as written; this row records the change. | Phase 5 | Resolved for this project; other projects unchecked |
| RR-81 | Deploy | Phase 6 code was deployed before its database migration. While `ai_usage_events` was missing, chat failed closed with `usage_unavailable` and the Settings usage panel showed a message about saved AI keys. The message was wrong and is corrected in this change; the migration fixes the failure. | Phase 6 | Resolved for the production project; redeploy needed for the corrected message |
| RR-82 | Setup | The Phase 6 SQL (`supabase/ai-usage.sql`) was applied to project `zkvdlbcjytvehiteqklg` as migration `phase6_ai_usage`, with its transaction wrapper removed. Its tables, constraints, RLS and policies were checked against the code. RR-72 is left as written; this row records the change. | Phase 6 | Resolved for this project; other projects unchecked |
