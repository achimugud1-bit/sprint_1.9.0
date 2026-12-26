/**
 * Pure helpers for cleaning Playwright / browser errors in the hosted browser service.
 */

const ANSI_CSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_OSC_RE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g;
const ANSI_SHORT_RE = /\u001b[@-_]/g;
const ORPHAN_ESC_CSI_RE = /\uFFFD\[[0-9;?]*[ -/]*[@-~]/g;
const ORPHAN_CSI_RE = /\[[0-9;?]+[mKABCDGHJfstu]/g;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const REPLACEMENT_GLYPH_RE = /\uFFFD+/g;

export function stripAnsiCodes(raw) {
  return String(raw ?? '')
    .replace(ANSI_OSC_RE, '')
    .replace(ANSI_CSI_RE, '')
    .replace(ANSI_SHORT_RE, '')
    .replace(ORPHAN_ESC_CSI_RE, '')
    .replace(ORPHAN_CSI_RE, '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(REPLACEMENT_GLYPH_RE, '')
    .replace(/[ \t]{2,}/g, ' ');
}

function formatTimeoutDuration(raw) {
  const ms = /timeout\s+(\d+)\s*ms/i.exec(raw);
  if (!ms) return '';
  const totalMs = Number(ms[1]);
  if (!Number.isFinite(totalMs) || totalMs <= 0) return '';
  if (totalMs < 1000) return `${Math.round(totalMs)}ms`;
  const sec = totalMs / 1000;
  return Number.isInteger(sec) ? `${sec}s` : `${sec.toFixed(1)}s`;
}

function cleanActionName(action, raw) {
  const src = `${action ?? ''} ${raw ?? ''}`.toLowerCase();
  if (/click/.test(src)) return 'click';
  if (/type|fill/.test(src)) return 'type';
  if (/navigate|goto/.test(src)) return 'navigate';
  if (/inspect/.test(src)) return 'inspect';
  return 'browser';
}

/** Convert any Playwright error into a short, plain-English, ANSI-free message. */
export function formatPlaywrightError(action, error) {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const cleaned = stripAnsiCodes(raw);
  const lower = cleaned.toLowerCase();
  const kind = cleanActionName(action, cleaned);
  const dur = formatTimeoutDuration(cleaned);
  const durParen = dur ? ` (${dur})` : '';

  if (/intercepts pointer events|another element .* receives pointer events|pointer events intercepted|covered by/.test(lower)) {
    return kind === 'type'
      ? 'Typing blocked — covered by another popup or overlay. Dismiss any popup or dialog first, then inspect the page again.'
      : 'Click blocked — covered by another popup or overlay. Dismiss any popup or dialog first, then inspect the page again.';
  }
  // "not visible" means the control itself is hidden or unstable, not that a popup covers it.
  if (/element is not visible|not visible|outside of the viewport|hidden/.test(lower)) {
    return kind === 'type'
      ? `Typing timed out${durParen} — that field is hidden or not visible. Inspect the page again.`
      : `Click timed out${durParen} — that control is hidden or not clickable yet. Inspect the page again, or try clicking its visible text.`;
  }
  if (/not editable|readonly|read-only/.test(lower)) {
    return 'Typing unavailable — that field is not editable right now.';
  }
  if (/not enabled|is disabled|control is disabled/.test(lower)) {
    return kind === 'type'
      ? 'Typing unavailable — that field is disabled right now.'
      : 'Click unavailable — that control is disabled right now.';
  }
  if (/not attached|element is not connected|detached from the dom/.test(lower)) {
    return 'That control changed on the page. Inspect the page again.';
  }
  if (/timeout\s+\d+\s*ms\s+exceeded|timeouterror|timed out/.test(lower)) {
    if (kind === 'click') return `Click timed out${durParen} — the control was not ready. Inspect the page again before retrying.`;
    if (kind === 'type') return `Typing timed out${durParen} — field may be blocked by a popup or not ready. Inspect the page again.`;
    if (kind === 'navigate') return `Opening page timed out${durParen} — the site took too long to respond.`;
    if (kind === 'inspect') return `Page inspection timed out${durParen} — the page may still be loading.`;
    return `Browser action timed out${durParen} — try again.`;
  }
  if (/target page, context or browser has been closed|session closed|browser has disconnected/.test(lower)) {
    return 'The hosted browser session ended. Stop it and start a new session.';
  }
  if (/execution context was destroyed|frame was detached|cannot find context with specified id/.test(lower)) {
    return 'The page changed before the action finished. Inspect the page again.';
  }
  if (/err_name_not_resolved|err_internet_disconnected|err_connection_refused|err_connection_timed_out|net::err_/.test(lower)) {
    return 'Could not reach that website. Check the address or try again.';
  }

  let concise = cleaned;
  const callLogIdx = concise.search(/\bCall log:/i);
  if (callLogIdx >= 0) concise = concise.slice(0, callLogIdx);
  concise = concise
    .replace(/locator\([^)]*\)(?:\.\w+\([^)]*\))*/gi, '')
    .replace(/<[a-z][^>]*>[\s\S]*?<\/[a-z]+>/gi, '')
    .replace(/<[a-z][^>]*>/gi, '')
    .replace(/^(?:Error:\s*)?(?:locator\.(?:click|fill|innerText)|page\.(?:goto|title)|frame\.\w+):\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (concise.length > 200) concise = `${concise.slice(0, 199).trimEnd()}…`;
  return concise || 'Browser action could not be completed.';
}
