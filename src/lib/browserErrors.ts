/**
 * Pure helpers for cleaning raw Playwright / browser errors and formatting chat action chips.
 * Zero runtime imports — safe to unit-test offline without DOM or network.
 */

export interface ToolChipLike {
  label: string;
  ok: boolean;
  detail?: string;
}

export interface FormattedToolChip {
  label: string;
  detail?: string;
  hint?: string;
  ok: boolean;
}

export interface BrowserToolFailure {
  label: string;
  detail: string;
  hint?: string;
}

const ANSI_CSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_OSC_RE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g;
const ANSI_SHORT_RE = /\u001b[@-_]/g;
const ORPHAN_ESC_CSI_RE = /\uFFFD\[[0-9;?]*[ -/]*[@-~]/g;
const ORPHAN_CSI_RE = /\[[0-9;?]+[mKABCDGHJfstu]/g;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const REPLACEMENT_GLYPH_RE = /\uFFFD+/g;

/** Strip real ANSI escapes and corrupted terminal color codes from saved or live error text. */
export function stripAnsiCodes(raw: string): string {
  return raw
    .replace(ANSI_OSC_RE, '')
    .replace(ANSI_CSI_RE, '')
    .replace(ANSI_SHORT_RE, '')
    .replace(ORPHAN_ESC_CSI_RE, '')
    .replace(ORPHAN_CSI_RE, '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(REPLACEMENT_GLYPH_RE, '')
    .replace(/[ \t]{2,}/g, ' ');
}

function formatTimeoutDuration(raw: string): string | null {
  const ms = /timeout\s+(\d+)\s*ms/i.exec(raw);
  if (!ms) return null;
  const totalMs = Number(ms[1]);
  if (!Number.isFinite(totalMs) || totalMs <= 0) return null;
  if (totalMs < 1000) return `${Math.round(totalMs)}ms`;
  const sec = totalMs / 1000;
  return Number.isInteger(sec) ? `${sec}s` : `${sec.toFixed(1)}s`;
}

function normalizeActionKind(action?: string, raw = ''): 'click' | 'type' | 'navigate' | 'inspect' | 'browser' {
  const src = `${action ?? ''} ${raw}`.toLowerCase();
  if (/browser_click|locator\.click|\bclick\b/.test(src)) return 'click';
  if (/browser_type|locator\.fill|\bfill\b|\btype\b/.test(src)) return 'type';
  if (/browser_navigate|page\.goto|\bnavigate\b/.test(src)) return 'navigate';
  if (/browser_inspect|\binspect\b/.test(src)) return 'inspect';
  return 'browser';
}

function trimRawPlaywrightNoise(clean: string): string {
  let text = clean;
  // Drop "Call log: ..." tail — the structured reasons were already extracted before calling this.
  const callLogIdx = text.search(/\bCall log:/i);
  if (callLogIdx >= 0) text = text.slice(0, callLogIdx);
  // Drop raw locator('...') and HTML element dumps like <a class="...">...</a>.
  text = text
    .replace(/locator\([^)]*\)(?:\.\w+\([^)]*\))*/gi, '')
    .replace(/<[a-z][^>]*>[\s\S]*?<\/[a-z]+>/gi, '')
    .replace(/<[a-z][^>]*>/gi, '')
    .replace(/^(?:Error:\s*)?(?:locator\.(?:click|fill|innerText)|page\.(?:goto|title)|frame\.\w+):\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > 150) text = `${text.slice(0, 149).trimEnd()}…`;
  return text;
}

function sentenceCase(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return trimmed;
  const capitalized = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capitalized) ? capitalized : capitalized;
}

/** Turn a raw browser / Playwright error into a short, plain-English, sentence-case summary. */
export function summarizeBrowserError(raw: string, action?: string): string {
  const cleaned = stripAnsiCodes(raw);
  const lower = cleaned.toLowerCase();
  const kind = normalizeActionKind(action, cleaned);
  const dur = formatTimeoutDuration(cleaned);
  const durParen = dur ? ` (${dur})` : '';

  if (/intercepts pointer events|another element .* receives pointer events|pointer events intercepted|covered by/.test(lower)) {
    if (kind === 'type') return 'Typing blocked — covered by another popup or overlay';
    return 'Click blocked — covered by another popup or overlay';
  }

  if (/element is not visible|not visible|outside of the viewport|hidden/.test(lower)) {
    if (kind === 'type') return `Typing timed out${durParen} — field is hidden or not visible`;
    return `Click timed out${durParen} — control is hidden or not clickable yet`;
  }

  if (/not editable|readonly|read-only/.test(lower)) {
    return 'Typing unavailable — field is not editable right now';
  }

  if (/not enabled|is disabled|control is disabled/.test(lower)) {
    return kind === 'type'
      ? 'Typing unavailable — field is disabled right now'
      : 'Click unavailable — control is disabled right now';
  }

  if (/not attached|element is not connected|detached from the dom/.test(lower)) {
    return kind === 'type'
      ? 'Field changed on the page — inspect the browser page again'
      : 'Control changed on the page — inspect the browser page again';
  }

  if (/timeout\s+\d+\s*ms\s+exceeded|timeouterror|timed out/.test(lower)) {
    if (kind === 'click') return `Click timed out${durParen} — control is blocked or not ready`;
    if (kind === 'type') return `Typing timed out${durParen} — field is blocked or not ready`;
    if (kind === 'navigate') return `Opening page timed out${durParen} — the site took too long to respond`;
    if (kind === 'inspect') return `Page inspection timed out${durParen} — the page may still be loading`;
    return `Browser action timed out${durParen} — try again`;
  }

  if (/target page, context or browser has been closed|session closed|browser has disconnected/.test(lower)) {
    return 'Hosted browser session ended — stop it and start a new session';
  }

  if (/execution context was destroyed|frame was detached|cannot find context with specified id/.test(lower)) {
    return 'Page changed before the action finished — inspect the browser page again';
  }

  if (/browser session not found/.test(lower)) {
    return 'Hosted browser session not found — start a new browser session';
  }

  if (/err_name_not_resolved|err_internet_disconnected|err_connection_refused|err_connection_timed_out|net::err_/.test(lower)) {
    return kind === 'navigate'
      ? 'Could not open that website — check the address or try again'
      : 'Browser lost connection to the page — inspect the page again';
  }

  const concise = trimRawPlaywrightNoise(cleaned);
  if (concise) return sentenceCase(concise);
  return 'Browser action could not be completed.';
}

function hintForBrowserFailure(cleanedRaw: string, kind: ReturnType<typeof normalizeActionKind>): string | undefined {
  const lower = cleanedRaw.toLowerCase();
  if (/intercepts pointer events|pointer events intercepted|covered by/.test(lower)) {
    return 'Close the popup or dialog covering it in the live browser, then inspect the page again.';
  }
  if (/element is not visible|not visible|hidden|not clickable/.test(lower)) {
    return 'Inspect the page again, or try clicking the visible text of that control.';
  }
  if (/timeout\s+\d+\s*ms\s+exceeded|timed out/.test(lower)) {
    return 'Check the live browser for popups or overlays, then inspect the page again before retrying.';
  }
  if (/not attached|element is not connected|execution context was destroyed|frame was detached/.test(lower)) {
    return 'Inspect the browser page again to refresh the visible controls.';
  }
  if (/browser session not found|target page, context or browser has been closed|session closed/.test(lower)) {
    return 'Start a fresh browser session in the workspace.';
  }
  if (/err_name_not_resolved|err_internet_disconnected|err_connection_refused|err_connection_timed_out|net::err_/.test(lower)) {
    return kind === 'navigate' ? 'Check that the web address is public and reachable.' : 'Inspect the browser page to see its current state.';
  }
  return undefined;
}

const BROWSER_TOOL_PREFIX: Record<string, string> = {
  browser_click: 'Click',
  browser_click_text: 'Click',
  browser_type: 'Typing',
  browser_navigate: 'Navigation',
  browser_inspect: 'Page inspection',
  browser_scroll: 'Scrolling',
  browser_press_key: 'Key press',
  browser_select_option: 'Dropdown choice',
  browser_go_back: 'Going back',
  browser_dismiss_dialog: 'Closing dialog',
  browser_wait: 'Wait',
};

/** Format a browser tool failure cleanly for both the chat chip and the model's tool result. */
export function formatBrowserToolFailure(toolName: string, error: unknown, index?: number): BrowserToolFailure {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const cleaned = stripAnsiCodes(raw);
  const kind = normalizeActionKind(toolName, cleaned);
  const label = summarizeBrowserError(raw, toolName);
  const hint = hintForBrowserFailure(cleaned, kind);
  const prefix = BROWSER_TOOL_PREFIX[toolName];
  const indexNote = typeof index === 'number' && Number.isInteger(index) && index >= 0 ? ` (control #${index})` : '';
  let detail = prefix ? `${label}${indexNote}.` : `${label}.`;
  if (hint) detail = `${detail} ${hint}`;
  return { label, detail, hint };
}

/** Strip ANSI/control noise from any non-browser tool error and keep it concise. */
export function sanitizeToolError(toolName: string, error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const cleaned = trimRawPlaywrightNoise(stripAnsiCodes(raw));
  return cleaned ? `${toolName} failed: ${cleaned}` : `${toolName} could not be completed.`;
}

const BROWSER_FAIL_MATCH = /^(browser_[a-z_]+)\s+failed:\s*([\s\S]+)$/i;

/**
 * Normalize any chat tool chip for display, including older saved chips that contain
 * raw Playwright ANSI codes or verbose Call logs.
 */
export function formatToolChip(chip: ToolChipLike): FormattedToolChip {
  const rawLabel = chip.label ?? '';
  const rawDetail = chip.detail;
  const cleanedLabel = stripAnsiCodes(rawLabel).replace(/\s+/g, ' ').trim();
  const cleanedDetail = rawDetail ? stripAnsiCodes(rawDetail).replace(/\s+/g, ' ').trim() : undefined;
  const hasNoise = /\u001b|\uFFFD|\[(?:0|1|2|22|31|32|33|36|39|90)m|Call log:|locator\.(?:click|fill)|page\.goto/i.test(`${rawLabel} ${rawDetail ?? ''}`);

  if (!chip.ok) {
    const match = BROWSER_FAIL_MATCH.exec(cleanedLabel);
    if (match) {
      const [, toolName, rest] = match;
      const fullRaw = rawDetail && /Call log:|element is not visible|intercepts pointer events|Timeout \d+ms/i.test(rawDetail)
        ? `${rest} ${rawDetail}`
        : rawLabel.replace(BROWSER_FAIL_MATCH, '$2');
      const formatted = formatBrowserToolFailure(toolName.toLowerCase(), fullRaw);
      return {
        label: formatted.label,
        detail: formatted.detail,
        hint: formatted.hint,
        ok: false,
      };
    }
    if (hasNoise) {
      const summary = summarizeBrowserError(`${rawLabel} ${rawDetail ?? ''}`);
      const kind = normalizeActionKind(undefined, `${rawLabel} ${rawDetail ?? ''}`);
      return {
        label: summary,
        detail: cleanedDetail && cleanedDetail.length <= 180 ? cleanedDetail : summary,
        hint: hintForBrowserFailure(`${rawLabel} ${rawDetail ?? ''}`, kind),
        ok: false,
      };
    }
    if (/^(?:Click|Typing|Opening page|Page inspection|Browser action|Hosted browser session)\b/i.test(cleanedLabel)) {
      const hintSource = `${cleanedLabel} ${cleanedDetail ?? ''}`;
      const hint = hintForBrowserFailure(hintSource, normalizeActionKind(undefined, hintSource));
      return {
        label: cleanedLabel,
        detail: cleanedDetail,
        hint,
        ok: false,
      };
    }
  }

  return {
    label: cleanedLabel || (chip.ok ? 'Completed' : 'Action did not complete'),
    detail: cleanedDetail,
    ok: chip.ok,
  };
}
