# Legacy parity: action by action

Compares the legacy service (`controls.mjs`, `policy.mjs`, and the action dispatch in `server.mjs`, from `origin/arena/cf12a188-sprint-1-9-0`) with the rebuild (`src/browser/actions.mjs`, `src/policy/*`, `src/browser/playwright-port.mjs`).

**Status key**
- **Match**: same behaviour, pinned by a test.
- **Changed (intended)**: the rebuild behaves differently on purpose. The reason is given. Labelled `INTENTIONAL` in the test name where one exists.
- **Changed (gap)**: a difference nobody intended. Each one found here was either fixed or is listed as remaining.
- **Live-only**: the behaviour is inside the Playwright port and only a real browser can check it. No unit test can prove it.

Test names refer to `test/integration/*.test.mjs`, `test/contract/*.test.mjs` and `test/unit/*.test.mjs`.

## Dispatch and validation

| Area | Legacy | Rebuild | Status | Proof / remaining difference |
|---|---|---|---|---|
| Action names | 12 cases in `server.mjs` switch; `default` throws | 12 actions; unknown action is `INVALID_REQUEST` | Match | `parseAction rejects unknown actions and bad fields with INVALID_REQUEST` |
| Body is JSON object | `readJson` 400 `Request JSON is invalid.` | `INVALID_REQUEST` 400 | Match | `a malformed action body is 400 INVALID_REQUEST` (contract/actions-http) |
| Approval token field | not present (legacy used raw `approved: true` plus `expectLabel`) | `approvalToken` string, max 128 chars, validated | Changed (intended, security) | `a client approved:true flag without a server token never performs a consequential click`; `an approval token longer than 128 characters is INVALID_REQUEST` |
| Client `approved: true` | Authorizes a consequential action when `expectLabel` matches | Ignored. Only a server token authorizes | Changed (intended, security) | `a client-supplied approved:true or a made-up token never authorizes an action` (unit/policy) |
| Max request body | 16 000 bytes for actions (legacy `MAX_BODY_BYTES = 16_000`) | 16 000 bytes, counted while reading | Match | `readJsonBody` in `src/http/respond.mjs`; http contract tests |

## Navigation

| Action | Legacy | Rebuild | Status | Proof / remaining difference |
|---|---|---|---|---|
| `navigate`, URL check | `browserUrl`: scheme, credentials, literal host and partial IPv4/IPv6 list. **No DNS.** | `assertPublicUrl` (same scheme and credential rules) + full IP classifier for every literal + DNS for names | Changed (intended, security) | `refused literal …` (53 cases, unit/ip-literal-policy); `navigate to a name that resolves to a private address …`; `navigate to a name that does not resolve is INVALID_REQUEST` |
| Non-web schemes | refused (`javascript:`, `file:`, …) | refused with `ACTION_BLOCKED` | Match | `LEGACY navigate to a non-web scheme is refused` (parity-legacy) |
| Credentials in URL | refused | refused | Match | `LEGACY navigate with credentials in the address is refused` |
| URL over 2048 chars | not checked | `INVALID_REQUEST` | Changed (intended, bound) | `LEGACY navigate with an address over 2048 characters is INVALID_REQUEST` |
| Invalid URL text | `Enter a complete web address.` | `INVALID_REQUEST` same message | Match | `LEGACY navigate with a non-URL is INVALID_REQUEST` |
| Navigate result | `goto` domcontentloaded, 25 s, then `finish()` | `goto` domcontentloaded, 25 s, then inspect | Match | Live-only for the timeout itself |
| Remote DNS | Browser resolves; backend does nothing | Backend checks, then the browser resolves on its own | Changed (partial). **Not closed.** | README "DNS protections". External dependency: provider egress policy. |

## Click

| Action | Legacy | Rebuild | Status | Proof / remaining difference |
|---|---|---|---|---|
| `click` by index: element missing or stale | `Choose a visible element from the latest browser inspection.` | `SESSION_STATE_CONFLICT`, `The page changed. Inspect it again…` | Changed (intended, error code) | `an index that was not part of the last inspection is a stale-page conflict` |
| `click` on a disabled control | error `That browser control is unavailable` | `ACTION_BLOCKED` (`classifyTarget` blocks disabled) | Changed (intended, error code) | `LEGACY click on a disabled control: refused, no click` |
| `click` sensitive label (Pay, Submit, Delete…) | `gateFor` needs approval | `classifyTarget` needs approval, with server token | Match (gate); token mechanism changed | `LEGACY sensitive words in a control label need approval`; `a submit control needs approval; the approved retry with the issued token proceeds exactly once` |
| `click` on a button inside a form (`formId`) | `requiresHumanControl` true, so `gateFor` returns **approval** (not a hard human stop) | `isSensitiveTarget` true, so classification is **approval** | Match | `classify.mjs` `tag === 'button' && formId`; same approval path as above |
| `click` link `href` check | only for `tag === 'a'` | for any element with a non-empty `href` | Changed (intended, broader) | `a link whose host resolves to a private address is refused before the click` |
| Click result | `rememberClickFocus(index, label)` then `finish()` | `perform('click')` remembers index and label; then inspect | Match | `type into a focused editor …` relies on it |
| `click_text`, match in inspection list | `matchControlText`: exact, prefix, substring | `findTextTarget`: same three steps | Match | Order and rule identical |
| `click_text`, DOM fallback | `getByText(query, exact:false)`, visible, first | Page-side scan, **now picks the most specific match** (a candidate with no matching descendant) instead of the first in document order | Changed (gap fixed). Selection is not Playwright's `getByText`. | Live-only: must be checked on a fixture page with nested containers (README staging check 5) |
| `click_text`, no match | throws `No visible control says "X". Inspect the page again.` | Same message as `SESSION_STATE_CONFLICT` | Match (restored) | `a text click with no matching control is refused as a page-changed conflict (legacy)` |
| `click_text` settle | 450 ms | 450 ms | Match | `actions wait the legacy settle time before reading the page` |
| Relative link `href` | `anchor.href` (absolute, resolved) | Previously read the raw attribute, so a relative link was refused as an invalid address. **Now resolved.** | Changed (gap fixed) | Live-only for `elementAt`/`findTextTarget`. Check in staging check 5. |

## Coordinates (`click_at`)

| Behaviour | Legacy | Rebuild | Status | Proof / remaining difference |
|---|---|---|---|---|
| Integer x and y | `clampPoint` error text | Same text, `INVALID_REQUEST` | Match | `click_at with fractional coordinates is refused` |
| Inside viewport | `0 ≤ x < width`, `0 ≤ y < height` (viewport from page, fallback 1280×800) | Same | Match | `click_at outside the viewport is refused…`; `click_at uses the page viewport for its bounds` |
| Viewport read | `page.viewportSize()` | `port.viewport(handle)`, same fallback | Match | Live-only for the real viewport |
| `button` | `left`, `right`, `double`; `undefined`, `null` and `''` mean left | `left`, `right`, `double`; **`null` and `''` are refused** | Changed (intended, contract types `button` as a closed enum) | `click_at right and double buttons are passed to the page; left is the default`; `INTENTIONAL: click_at button null is refused`; `INTENTIONAL: click_at button empty string is refused` |
| No recognized element at the point | **Clicks blindly** | **Never clicks.** Returns `needsHuman` | Changed (intended, security). Blind click is not restored. | `click_at with no recognized element never clicks` (integration); `click_at with no recognized element returns a manual-control result and never clicks` (unit) |
| Disabled element at the point | refused, `disabled right now` | `ACTION_BLOCKED` | Changed (intended, error code) | `classifyTarget` blocks disabled (unit/policy) |
| Sensitive element at the point | `pointClickDecision` needs human, approval via `expectLabel` | Needs approval, bound to point and element through the fingerprint | Changed (intended, token mechanism) | `click_at on a sensitive control needs approval, bound to that point and element` |
| Link at the point | `browserUrl(target.href)` | `assertNavigableUrl(target.href)` | Changed (intended, DNS) | `a link whose host resolves…` (click) |
| Settle | 450 ms | 450 ms | Match | `SETTLE.click_at` |
| Cursor overlay | `drawCursor`, removed before screenshot | Same in port (`CURSOR`) | Live-only | Visual; not testable offline |

## Typing (`type`)

| Behaviour | Legacy | Rebuild | Status | Proof / remaining difference |
|---|---|---|---|---|
| Text limit 4 000 characters | `Text is too long to enter.` | Same message, `INVALID_REQUEST` | Match | `LEGACY type text over 4000 characters is INVALID_REQUEST before any browser call` |
| Index must be an integer | `indexOf` error | `INVALID_REQUEST` | Match | `parseAction rejects unknown actions and bad fields` |
| Ordinary `input`, `textarea` | `fill` after `fieldOk` | `fill` after `fieldOk` | Match | `typing into an ordinary field proceeds` |
| Blocked input types | `password, file, submit, button, hidden, checkbox, radio, image, reset` | Same list | Match | `type into a checkbox or button is not typed into; it is handed to the person` |
| Password and file fields | `needsHuman`, sensitive message | `needsHuman`, same sensitive message, checked **first** | Match (message reached by a different path) | `a password field is handed to the person, never typed into` |
| Missing index (overlay editor) | `target` undefined, so the focused box is considered, and `indexIsLastClick` returns true | **Restored.** Missing index no longer throws; focused-box path applies | Changed (gap fixed) | `LEGACY type with a missing index: the focused box is used only when it matches the last click` |
| Focused box, last-click check | `indexIsLastClick` and `focusMatchesLastClick` | Same two checks | Match | `type into a focused editor is allowed only when it is the box the last click focused`; `the focus fallback refuses a focus that was not the last click` |
| Focused box, single line | `hasLineBreak` after the gate | Same order | Match | `focus fallback text must be a single line` |
| Typed value binding | none (raw approval) | Approval token bound to a hash of the value | Changed (intended, security) | `an approval for one typed value cannot be replayed with a different value` |
| Type result | `page.keyboard.type` with 15 ms delay for focused box | `keyboard.type` with 15 ms delay | Match | Live-only for timing |
| Settle | none | none | Match | |

## Key presses (`press_key`)

| Behaviour | Legacy | Rebuild | Status | Proof / remaining difference |
|---|---|---|---|---|
| Allowlist | `Escape, Enter, Tab, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, PageUp, PageDown, Home, End` | Same list | Match | `press_key only accepts the legacy allowlist…` |
| Refused key | error with the allowed list | `INVALID_REQUEST` with the same list, before any browser call | Match | Same test |
| Enter on a form control, button, or link | `needsHuman` | `needsHuman` | Match | `Enter on a button or link is for the person`; `Enter on a form control is for the person (legacy rule)` |
| Enter on a sensitive field | `needsHuman` | `needsHuman` | Match | `Enter on a sensitive field is for the person` |
| Enter on a focused plain element (no form, not button or link, not sensitive) | allowed | allowed | Match | `LEGACY Enter on a focused plain element … proceeds` (parity-legacy) |
| Enter with **no** known focus | **Allowed** (`active` null) | `needsHuman` | Changed (intended, stricter). Reason: focus can sit inside a cross-origin frame the page cannot report, and Enter there could submit. | `INTENTIONAL: Enter with no known focus is handed to the person` |
| Other allowed keys with no focus | allowed | allowed | Match | `LEGACY other allowed keys proceed with no focus check` |
| Settle | 250 ms | 250 ms | Match | `SETTLE.press_key` |

## Selection (`select_option`)

| Behaviour | Legacy | Rebuild | Status | Proof / remaining difference |
|---|---|---|---|---|
| Target must be a `select` | error `Choose a dropdown from the latest browser inspection.` | `INVALID_REQUEST` with the same message | Match | `select_option on something that is not a dropdown is refused` |
| Disabled dropdown | error | `ACTION_BLOCKED` | Changed (intended, error code) | `LEGACY select_option on a disabled dropdown: refused, no selection` |
| Option text limit 200 | `Choose the option to select.` | `INVALID_REQUEST`, same message | Match | `LEGACY select_option over 200 characters is INVALID_REQUEST` |
| Option classification | `gateFor(target, option)` | `gate('select_option', {…, text: option})` | Match | `select_option with a sensitive option needs approval; a plain option proceeds` |
| Option matching | label first, then value (`selectControlOption`) | Label, then value, in `playwright-port.mjs` | Match | Live-only for the Playwright call |
| Replay | none | Token bound to the option text | Changed (intended, security) | `an approval for one option cannot be replayed for another` |

## Scroll and wait

| Behaviour | Legacy | Rebuild | Status | Proof / remaining difference |
|---|---|---|---|---|
| Direction | `up, down, top, bottom` | Same | Match | `scroll amount is clamped…` |
| Amount | clamp 100–3000, default 600, non-number means default | Same | Match | `scroll amount is clamped to 100..3000 and defaults to 600` |
| Wait ms | clamp 500–3000, default 1000 | Same | Match | `wait is clamped to 500..3000 ms and defaults to 1000` |
| Wait ms as a numeric string | `Number("2000")` accepted | **Refused** `INVALID_REQUEST` | Changed (intended, contract types `ms` as a number) | `INTENTIONAL: wait with a numeric string is INVALID_REQUEST` |
| Wait ms not a number | error `Wait time must be a number of milliseconds.` | same message | Match | `wait is clamped…` (throws case) |
| Scroll settle | 300 ms | 300 ms | Match | `SETTLE.scroll` |

## Back and forward

| Behaviour | Legacy | Rebuild | Status | Proof / remaining difference |
|---|---|---|---|---|
| No earlier page | `There is no earlier page to go back to.` | `INVALID_REQUEST`, same message | Match | `going back with no earlier page is INVALID_REQUEST` |
| Success | `goBack`, then `finish(300)` | `go_back`, then inspect after 300 ms | Match | `LEGACY go_back to an allowed page: performed, then the page is inspected` |
| Destination not allowed | `browserUrl` (literal only), then `about:blank`, error | DNS-aware re-check, then `about:blank`, `ACTION_BLOCKED` | Changed (intended, DNS) | `going back to a disallowed address clears the page and reports ACTION_BLOCKED` |

## Screenshots and inspection

| Behaviour | Legacy | Rebuild | Status | Proof / remaining difference |
|---|---|---|---|---|
| `inspect` | `inspectPage`: 80 elements, 12 000 chars | Same limits (`MAX_ELEMENTS`, `MAX_PAGE_CHARS`) | Match | `inspect and screenshot do not need approval and do not change the page` |
| `screenshot` | jpeg, quality 70, returns `{ screenshot, page }` | jpeg, quality 70, returns `{ screenshot, page }` | Match | `screenshot returns the image and the page` |
| `screenshot` `width`/`height` | viewport | viewport (fallback 1280×800) | Match | `screenshot returns the image and the page` |
| Owner check | session lookup in legacy `server.mjs` | `ownedLocal` before any action | Match | `user B cannot act on user A's session, and no browser operation runs` |

## Approval and error mapping

| Behaviour | Legacy | Rebuild | Status | Proof / remaining difference |
|---|---|---|---|---|
| Approval mechanism | `needsApproval` + `approved: true` + `expectLabel` | `needsApproval` + `approvalToken`, single-use, 120 s, bound to user, session, action, target | Changed (intended, security) | `approval: the first attempt returns a token; the approved click proceeds once`; `a token expires`; `a token is bound to the user, session, action and target` |
| Unexpected browser failure | `formatPlaywrightError`: user-facing text, e.g. `Click blocked — covered by X` | One stable `SESSION_STATE_CONFLICT`, `Could not complete that browser action…`, no detail, not retried | Changed (intended). **Remaining difference:** the "covered by" hint is lost. Restoring it would echo page content into an error. | `a browser failure is SESSION_STATE_CONFLICT with no raw detail, and is not retried` |
| Unclassified errors | `server.mjs` catch: status **400** with the raw `error.message` passed through | Unknown errors become `INTERNAL_ERROR` with no detail. Browser failures become `SESSION_STATE_CONFLICT`. | Changed (intended). Legacy leaked raw error text to the client, which the rebuild does not do. | `errors.test`; `a browser failure is SESSION_STATE_CONFLICT with no raw detail` |
| Status codes | legacy: explicit `401`, `403`, `404`, `503` in places; everything else `400`; method mismatch `405` `{ error }` | Codes table, `retryable` flags, `405` with `METHOD_NOT_ALLOWED` | Changed (intended, contract) | `spec-parity` (`unknown paths are 404 NOT_FOUND; wrong methods are 405 METHOD_NOT_ALLOWED`) |

## Timing summary

| Action | Legacy settle (ms) | Rebuild settle (ms) | Status |
|---|---|---|---|
| `click_at` | 450 | 450 | Match |
| `click_text` (matched) | 450 | 450 | Match |
| `click` (index) | 0 | 0 | Match |
| `press_key` | 250 | 250 | Match |
| `scroll` | 300 | 300 | Match |
| `go_back` | 300 | 300 | Match |
| `wait` | the requested time | the requested time | Match |

## Remaining differences (not closed)

1. **Remote browser DNS** (navigate, click, go back). The backend check and the browser's own lookup are separate. External dependency: provider egress policy. Not closed by this service.
2. **Blind `click_at`** is intentionally not restored. Legacy clicked a point with no recognized control.
3. **Browser failure hint** ("covered by X") is not restored. Generic message only.
4. **`click_text` DOM fallback** selection is changed to "most specific match" and is not Playwright's `getByText`. Only a live fixture can show whether it picks the same element in every real page.
5. **Relative-link and overlay behaviour**, the cursor overlay, and every timing value are live-only.
6. **`button: null`, numeric-string `wait`, and `''` for button** are refused. Intended, because the contract types them strictly.
