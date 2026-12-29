/**
 * Groq assistant — optional, online-only. The app stays fully offline without a key.
 * The key is saved encrypted on the server for the signed-in account (see aiSlots.ts). Chat requests go through
 * the browser service, which adds the key. The key is never stored in the browser or in the bundle.
 *
 * Routing: text-only chats → GPT-OSS 120B; messages that carry images → Qwen 3.8
 * (multimodal, same Groq key).
 */
import { GROQ_VISION_MODEL_ID, fitImageBudget, imageLimitFor } from './imageBudget.ts';
import { type GroqRoute, groqChatRoute, groqReady } from './aiSlots.ts';

export { groqReady };
export const GROQ_MODEL = 'openai/gpt-oss-120b';       // replies & chats
export const GROQ_VISION_MODEL = GROQ_VISION_MODEL_ID;   // image understanding (limit: imageBudget.ts)
/** The direct Groq endpoint. The app no longer calls it from the browser; the browser service proxies to it. */
export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GROQ_CONSOLE = 'https://console.groq.com/keys';

const WEB_SEARCH_ENABLED_LINE =
  'Use browser_search for current facts, not for timeless questions or app data. Cite sources with Markdown links; do not send app details in search queries.';
const WEB_SEARCH_DISABLED_LINE =
  'Web search is unavailable for this reply. Do not claim to have checked current sources.';

const DEFAULT_NET_RETRY_MS = 1200;
const DEFAULT_TRANSIENT_RETRY_MS = 900;
const DEFAULT_MAX_AUTO_WAIT_SEC = 4;
const MAX_ERROR_TEXT_CHARS = 280;

/** Resolves where chat requests go, or throws a GroqError the chat screen already shows. */
async function groqRouteOrThrow(): Promise<GroqRoute> {
  const route = await groqChatRoute();
  if (route.ok) return route;
  if (route.reason === 'not_signed_in') {
    throw new GroqError('Sign in to use Groq AI. Your key is kept on the server for your account.', { kind: 'auth', transient: false });
  }
  if (route.reason === 'not_configured') {
    throw new GroqError('Groq AI is not set up on this app yet.', { kind: 'auth', transient: false });
  }
  throw new GroqError('No Groq key yet — add it in Settings → Groq AI.', { kind: 'auth', transient: false });
}

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ChatMsg {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ContentPart[];
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolDef {
  // 'function' = local tool we execute; 'browser_search' = Groq server-side web search
  type: string;
  function?: { name: string; description: string; parameters: Record<string, unknown> };
}

/** Built-in web search — Groq runs it server-side and the answer carries citations. */
export const BROWSER_SEARCH_TOOL: ToolDef = { type: 'browser_search' };

export function modelForGroq(messages: readonly ChatMsg[]): typeof GROQ_MODEL | typeof GROQ_VISION_MODEL {
  return messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'))
    ? GROQ_VISION_MODEL : GROQ_MODEL;
}

/** GPT-OSS can use Groq's browser search; Qwen vision accepts function and MCP tools only. */
export function toolsForGroq(messages: readonly ChatMsg[], tools: readonly ToolDef[]): ToolDef[] {
  return modelForGroq(messages) === GROQ_VISION_MODEL
    ? tools.filter((tool) => tool.type === 'function' || tool.type === 'mcp') : [...tools];
}

function reasoningForGroq(model: ReturnType<typeof modelForGroq>, effort: 'low' | 'medium' | 'high') {
  return model === GROQ_VISION_MODEL
    ? { reasoning_effort: 'medium', reasoning_format: 'hidden' }
    : { reasoning_effort: effort, include_reasoning: false };
}

export type GroqErrorKind =
  | 'auth'
  | 'rate_limit'
  | 'context_limit'
  | 'model'
  | 'browser_search'
  | 'parse_failure'
  | 'transient'
  | 'network'
  | 'filtered'
  | 'length'
  | 'stream'
  | 'request'
  | 'incomplete'
  | 'empty'
  | 'unknown';

export class GroqError extends Error {
  readonly kind: GroqErrorKind;
  readonly status?: number;
  readonly retryAfterSec?: number;
  readonly transient: boolean;
  readonly usedBrowserSearch: boolean;
  readonly partialText?: string;
  readonly code?: string;
  readonly errorType?: string;

  constructor(
    message: string,
    meta: {
      kind: GroqErrorKind;
      status?: number;
      retryAfterSec?: number;
      transient?: boolean;
      usedBrowserSearch?: boolean;
      partialText?: string;
      code?: string;
      errorType?: string;
    },
  ) {
    super(message);
    this.name = 'GroqError';
    this.kind = meta.kind;
    this.status = meta.status;
    this.retryAfterSec = meta.retryAfterSec;
    this.transient = meta.transient ?? false;
    this.usedBrowserSearch = meta.usedBrowserSearch ?? false;
    this.partialText = meta.partialText;
    this.code = meta.code;
    this.errorType = meta.errorType;
  }
}

export function isGroqAuthError(err: unknown): boolean {
  return err instanceof GroqError && err.kind === 'auth';
}

export function isGroqRateLimitError(err: unknown): boolean {
  return err instanceof GroqError && err.kind === 'rate_limit';
}

function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = text.charCodeAt(max - 1);
  const cut = end >= 0xd800 && end <= 0xdbff ? max - 1 : max;
  return `${text.slice(0, cut).trimEnd()}…`;
}

/** Remove credentials, markup noise, and control characters while preserving the real error cause. */
export function sanitizeGroqErrorText(raw: string, secretKey = ''): string {
  let text = raw;
  const trimmedKey = secretKey.trim();
  if (trimmedKey) text = text.split(trimmedKey).join('[redacted]');
  text = text
    .replace(/gsk_[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/Bearer\s+[^\s,;'"<>]+/gi, 'Bearer [redacted]');
  if (/^\s*</.test(text) || /<!doctype|<html[\s>]/i.test(text)) {
    text = text.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ');
  }
  text = text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-_]/g, '')
    .replace(/\uFFFD\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\[[0-9;?]+[mKABCDGHJfstu]/g, '')
    .replace(/\uFFFD+/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clipText(text, MAX_ERROR_TEXT_CHARS);
}

export function parseRetryAfterSec(header?: string | null, message?: string): number | undefined {
  if (header) {
    const trimmed = header.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const seconds = Number(trimmed);
      if (Number.isFinite(seconds) && seconds >= 0) return seconds;
    } else {
      const ms = Date.parse(trimmed);
      if (Number.isFinite(ms) && ms >= Date.now()) return Math.ceil((ms - Date.now()) / 1000);
    }
  }
  if (!message) return undefined;
  const msMatch = /(?:try again in|retry (?:again )?in|retry after|wait)\s+(\d+(?:\.\d+)?)\s*ms\b/i.exec(message);
  if (msMatch) {
    const ms = Number(msMatch[1]);
    if (Number.isFinite(ms) && ms >= 0) return Math.max(0.1, Math.round((ms / 1000) * 100) / 100);
  }
  const combined = /(?:try again in|retry (?:again )?in|retry after|wait)\s+(?:(\d+)\s*m(?:in(?:ute)?s?)?\s*(?:(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?)?|(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?)\b/i.exec(message);
  if (combined) {
    const minutes = combined[1] ? Number(combined[1]) : 0;
    const seconds = combined[2] ? Number(combined[2]) : combined[3] ? Number(combined[3]) : 0;
    const total = minutes * 60 + seconds;
    if (Number.isFinite(total) && total >= 0) return Math.round(total * 10) / 10;
  }
  const minOnly = /(?:try again in|retry (?:again )?in|retry after|wait)\s+(\d+(?:\.\d+)?)\s*m(?:in(?:ute)?s?)\b/i.exec(message);
  if (minOnly) {
    const total = Number(minOnly[1]) * 60;
    if (Number.isFinite(total) && total >= 0) return Math.round(total);
  }
  return undefined;
}

function formatSeconds(sec: number): string {
  if (sec < 1) return `${Math.max(1, Math.round(sec * 1000))}ms`;
  if (sec < 60) return `${Math.ceil(sec)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.ceil(sec % 60);
  return rem ? `${mins}m ${rem}s` : `${mins}m`;
}

interface ExtractedErrorDetails {
  message?: string;
  type?: string;
  code?: string;
  status?: number;
  retryAfterSec?: number;
  hasFailedGeneration?: boolean;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Extract message, type, code, and status from Groq/OpenAI error envelopes and plain text. */
export function extractGroqErrorDetails(
  raw: unknown,
  opts: { fallbackStatus?: number; retryAfterHeader?: string | null; secretKey?: string } = {},
): ExtractedErrorDetails {
  let message: string | undefined;
  let type: string | undefined;
  let code: string | undefined;
  let status: number | undefined = opts.fallbackStatus;
  let hasFailedGeneration = false;

  const visit = (value: unknown, depth: number) => {
    if (depth > 4 || value === null || value === undefined) return;
    if (typeof value === 'string') {
      if (!message) message = value;
      return;
    }
    if (typeof value === 'number') {
      if (status === undefined && Number.isInteger(value) && value >= 400 && value <= 599) status = value;
      return;
    }
    if (typeof value !== 'object') return;
    const obj = value as Record<string, unknown>;
    if (obj.error !== undefined) visit(obj.error, depth + 1);
    if (obj.x_groq && typeof obj.x_groq === 'object') {
      const xgroq = obj.x_groq as Record<string, unknown>;
      if (xgroq.error !== undefined) visit(xgroq.error, depth + 1);
    }
    if (Array.isArray(obj.choices) && obj.choices[0] && typeof obj.choices[0] === 'object') {
      const choiceObj = obj.choices[0] as Record<string, unknown>;
      if (choiceObj.error !== undefined) visit(choiceObj.error, depth + 1);
      if (choiceObj.finish_details && typeof choiceObj.finish_details === 'object') {
        visit(choiceObj.finish_details, depth + 1);
      }
    }
    message = message ?? asNonEmptyString(obj.message) ?? asNonEmptyString(obj.detail) ?? asNonEmptyString(obj.error_description);
    type = type ?? asNonEmptyString(obj.type) ?? asNonEmptyString(obj.error_type);
    if (obj.failed_generation !== undefined && obj.failed_generation !== null) hasFailedGeneration = true;
    const rawCode = obj.code ?? obj.status ?? obj.status_code;
    const numCode = typeof rawCode === 'number'
      ? rawCode
      : typeof rawCode === 'string' && /^\d{3}$/.test(rawCode.trim()) ? Number(rawCode.trim()) : undefined;
    if (numCode !== undefined && Number.isInteger(numCode) && numCode >= 400 && numCode <= 599) {
      if (status === undefined) status = numCode;
      if (typeof rawCode !== 'string') {
        // numeric status code, no separate error code string
      } else {
        const codeStr = asNonEmptyString(rawCode);
        if (codeStr) code = code ?? codeStr;
      }
    } else {
      const codeStr = asNonEmptyString(rawCode);
      if (codeStr) {
        code = code ?? codeStr;
        if (!message && /\s/.test(codeStr)) message = codeStr;
      }
    }
  };

  visit(raw, 0);
  const cleanMessage = message ? sanitizeGroqErrorText(message, opts.secretKey) || undefined : undefined;
  const cleanType = type ? sanitizeGroqErrorText(type, opts.secretKey) || undefined : undefined;
  const cleanCode = code ? sanitizeGroqErrorText(code, opts.secretKey) || undefined : undefined;
  const retryAfterSec = parseRetryAfterSec(opts.retryAfterHeader, cleanMessage);
  return hasFailedGeneration
    ? { message: cleanMessage, type: cleanType, code: cleanCode, status, retryAfterSec, hasFailedGeneration: true }
    : { message: cleanMessage, type: cleanType, code: cleanCode, status, retryAfterSec };
}

function codeSuffix(details: ExtractedErrorDetails): string {
  const code = details.code;
  if (!code || code.toLowerCase() === 'error') return '';
  if (details.message && details.message.toLowerCase().includes(code.toLowerCase())) return '';
  return ` (${code})`;
}

export function isBrowserSearchErrorText(text: string): boolean {
  return /browser_search|web[\s_-]*search|search[\s_-]*tool/i.test(text);
}

function buildGroqError(params: {
  details: ExtractedErrorDetails;
  model: string;
  usedBrowserSearch: boolean;
  hasLocalToolHistory: boolean;
  inStream: boolean;
  partialText?: string;
}): GroqError {
  const { details, model, usedBrowserSearch, hasLocalToolHistory, inStream, partialText } = params;
  const status = details.status;
  const hay = `${details.code ?? ''} ${details.type ?? ''} ${details.message ?? ''}`.toLowerCase();
  const suffix = codeSuffix(details);

  if (status === 401 || status === 403 || /invalid[\s_-]*api[\s_-]*key|authentication[\s_-]*error|permission[\s_-]*denied|forbidden/i.test(hay)) {
    const codeStatus = status ?? 401;
    const msg = details.message
      ? `Groq key or access rejected (HTTP ${codeStatus}): ${details.message} — check it in Settings → Groq AI.`
      : `Groq key rejected — check it in Settings → Groq AI.`;
    return new GroqError(msg, { kind: 'auth', status: codeStatus, transient: false, usedBrowserSearch, partialText, code: details.code, errorType: details.type });
  }

  if (status === 429 || /rate[\s_-]*limit|tokens_exceeded|requests_exceeded/i.test(hay)) {
    const waitAlreadyStated = Boolean(details.message && /(?:try again in|retry (?:again )?in|retry after|wait)\b/i.test(details.message));
    const waitHint = details.retryAfterSec !== undefined
      ? ` Try again in about ${formatSeconds(details.retryAfterSec)}.`
      : ' Wait a moment and retry.';
    let msg: string;
    if (details.message) {
      const base = /^groq rate limit/i.test(details.message) ? details.message : `Groq rate limit reached: ${details.message}`;
      msg = waitAlreadyStated ? base : `${base}${waitHint}`;
    } else {
      msg = `Groq rate limit reached${details.code ? ` (${details.code})` : ''}.${waitHint}`;
    }
    return new GroqError(msg, { kind: 'rate_limit', status, retryAfterSec: details.retryAfterSec, transient: false, usedBrowserSearch, partialText, code: details.code, errorType: details.type });
  }

  if (status === 413 || /context[\s_-]*length[\s_-]*exceeded|request too large|maximum context length|prompt too long|payload too large/i.test(hay)) {
    const msg = details.message
      ? `Request exceeded Groq's size or context limit: ${details.message}`
      : `Request exceeded Groq's size or context limit${status ? ` (HTTP ${status})` : ''}. Try a shorter message or fewer attachments.`;
    return new GroqError(msg, { kind: 'context_limit', status, transient: false, usedBrowserSearch, partialText, code: details.code, errorType: details.type });
  }

  if (usedBrowserSearch && (isBrowserSearchErrorText(hay) || (!hasLocalToolHistory && /(?:server|built-?in)[\s_-]*tool/i.test(hay)))) {
    const msg = details.message
      ? `Groq web search failed: ${details.message}`
      : 'Groq web search failed for this request.';
    return new GroqError(msg, { kind: 'browser_search', status, transient: false, usedBrowserSearch, partialText, code: details.code, errorType: details.type });
  }

  if (status === 404 || /model_not_found|model_decommissioned|model_unavailable|model_not_active|invalid_model|model_not_supported/i.test(hay)) {
    const msg = details.message
      ? `Model unavailable (${model}): ${details.message}`
      : `Model unavailable right now (${model}) — try again shortly.`;
    return new GroqError(msg, { kind: 'model', status, transient: false, usedBrowserSearch, partialText, code: details.code, errorType: details.type });
  }

  if (/content_filter|content_policy|safety_filter/i.test(hay)) {
    const msg = details.message
      ? `Groq filtered the reply: ${details.message}`
      : 'Groq filtered the reply before it finished.';
    return new GroqError(msg, { kind: 'filtered', status, transient: false, usedBrowserSearch, partialText, code: details.code, errorType: details.type });
  }

  const isTransientStatus = status !== undefined && [408, 500, 502, 503, 504, 524, 529].includes(status);
  const isTransientCode = /overloaded|service[\s_-]*unavailable|temporarily[\s_-]*unavailable|internal[\s_-]*server[\s_-]*error|server[\s_-]*error|upstream[\s_-]*error|over[\s_-]*capacity|gateway[\s_-]*timeout|request[\s_-]*timeout|\btimeout\b|\b524\b|bad[\s_-]*gateway|stream[\s_-]*error/i.test(hay);
  if (isTransientStatus || isTransientCode) {
    const statusLabel = status ? ` (HTTP ${status})` : '';
    const msg = inStream
      ? (details.message
        ? `Groq reported a temporary service error during the reply${statusLabel}: ${details.message}`
        : `Groq reported a temporary service error during the reply${statusLabel}.`)
      : (details.message
        ? `Groq had a temporary service issue${statusLabel}: ${details.message}`
        : `Groq had a temporary service issue${statusLabel}.`);
    return new GroqError(msg, { kind: 'transient', status, transient: true, usedBrowserSearch, partialText, code: details.code, errorType: details.type });
  }

  if (details.hasFailedGeneration || /tool[\s_-]*use[\s_-]*failed|output[\s_-]*parse[\s_-]*failed|json[\s_-]*validate[\s_-]*failed|failed[\s_-]*generation|parsing failed|tool call validation failed/i.test(hay)) {
    const msg = inStream
      ? (details.message
        ? `Groq reported a reply-format error during the reply: ${details.message}${suffix}`
        : `Groq reported a reply-format error during the reply${suffix}.`)
      : (details.message
        ? `Groq could not format the response: ${details.message}${suffix}`
        : `Groq could not format the response${suffix}.`);
    return new GroqError(msg, { kind: 'parse_failure', status, transient: false, usedBrowserSearch, partialText, code: details.code, errorType: details.type });
  }

  if (status === 400 || status === 422 || /invalid[\s_-]*request[\s_-]*error|unprocessable/i.test(hay)) {
    const msg = inStream
      ? (details.message
        ? `Groq reported an error during the reply: ${details.message}${suffix}`
        : `Groq reported an error during the reply${status ? ` (HTTP ${status})` : ''}${suffix}.`)
      : (details.message
        ? `Groq rejected the request${status ? ` (HTTP ${status})` : ''}: ${details.message}${suffix}`
        : `Groq rejected the request${status ? ` (HTTP ${status})` : ''}${suffix}.`);
    return new GroqError(msg, { kind: 'request', status, transient: false, usedBrowserSearch, partialText, code: details.code, errorType: details.type });
  }

  if (inStream) {
    const msg = details.message
      ? `Groq reported an error during the reply: ${details.message}${suffix}`
      : details.code
        ? `Groq reported an error during the reply (${details.code}).`
        : 'Groq reported an error during the reply without details.';
    return new GroqError(msg, {
      kind: 'stream',
      status,
      transient: !details.message && !details.code,
      usedBrowserSearch,
      partialText,
      code: details.code,
      errorType: details.type,
    });
  }

  const msg = details.message
    ? `Groq rejected the request${status ? ` (HTTP ${status})` : ''}: ${details.message}${suffix}`
    : details.code
      ? `Groq rejected the request${status ? ` (HTTP ${status})` : ''} (${details.code}).`
      : `Groq rejected the request${status ? ` (HTTP ${status})` : ''}.`;
  return new GroqError(msg, { kind: 'request', status, transient: false, usedBrowserSearch, partialText, code: details.code, errorType: details.type });
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted || (err instanceof DOMException && err.name === 'AbortError') || (err instanceof Error && err.name === 'AbortError'));
}

async function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    signal?.throwIfAborted();
    return;
  }
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  signal?.throwIfAborted();
}

function disableWebSearchInMessages(messages: readonly ChatMsg[]): ChatMsg[] {
  return messages.map((m) => {
    if (m.role !== 'system' || typeof m.content !== 'string' || !m.content.includes(WEB_SEARCH_ENABLED_LINE)) return m;
    return { ...m, content: m.content.replace(WEB_SEARCH_ENABLED_LINE, WEB_SEARCH_DISABLED_LINE) };
  });
}

async function fetchWithNetworkRetry(
  body: Record<string, unknown>,
  route: GroqRoute,
  signal: AbortSignal | undefined,
  netDelayMs: number,
): Promise<{ res: Response; networkRetried: boolean }> {
  const key = route.secret;
  const doFetch = () =>
    fetch(route.url, {
      method: 'POST',
      headers: route.headers,
      body: JSON.stringify(body),
      signal,
    });

  try {
    return { res: await doFetch(), networkRetried: false };
  } catch (err) {
    signal?.throwIfAborted();
    if (isAbortError(err, signal)) throw err;
    // transient blip — wait briefly and try once more before giving up
    await abortableDelay(netDelayMs, signal);
    try {
      return { res: await doFetch(), networkRetried: true };
    } catch (err2) {
      signal?.throwIfAborted();
      if (isAbortError(err2, signal)) throw err2;
      const cause = sanitizeGroqErrorText(err2 instanceof Error ? err2.message : String(err2), key);
      const detail = cause && !/^fetch failed$/i.test(cause) ? ` (${cause})` : '';
      throw new GroqError(
        "Can't reach Groq (connection failed)" + detail + '. Check you are online and retry. ' +
        'If it keeps happening, allow this site in your browser shield (Brave: tap the lion icon → allow) — it must reach api.groq.com.',
        { kind: 'network', transient: true },
      );
    }
  }
}

async function readHttpGroqError(
  res: Response,
  model: string,
  key: string,
  usedBrowserSearch: boolean,
  hasLocalToolHistory: boolean,
): Promise<GroqError> {
  const rawText = await res.text().catch(() => '');
  let parsed: unknown = rawText;
  if (rawText.trim()) {
    try { parsed = JSON.parse(rawText); } catch { /* plain text error body */ }
  } else {
    parsed = undefined;
  }
  const details = extractGroqErrorDetails(parsed, {
    fallbackStatus: res.status,
    retryAfterHeader: res.headers.get('retry-after'),
    secretKey: key,
  });
  return buildGroqError({ details, model, usedBrowserSearch, hasLocalToolHistory, inStream: false });
}

function nextSafeRecovery(
  err: unknown,
  state: { recoveredOnce: boolean; hasBrowserSearch: boolean; anyEmitted: boolean; maxAutoWaitSec: number; transientDelayMs: number; signal?: AbortSignal },
): { retry: true; delayMs: number; dropBrowserSearch: boolean } | { retry: false } {
  if (state.signal?.aborted || isAbortError(err, state.signal)) return { retry: false };
  if (state.recoveredOnce || state.anyEmitted || !(err instanceof GroqError)) return { retry: false };
  if (state.hasBrowserSearch && err.kind === 'browser_search') {
    return { retry: true, delayMs: 0, dropBrowserSearch: true };
  }
  if (err.kind === 'parse_failure') {
    return { retry: true, delayMs: state.transientDelayMs, dropBrowserSearch: state.hasBrowserSearch };
  }
  if (err.transient) {
    return { retry: true, delayMs: state.transientDelayMs, dropBrowserSearch: false };
  }
  if (err.kind === 'rate_limit' && err.retryAfterSec !== undefined && err.retryAfterSec >= 0 && err.retryAfterSec <= state.maxAutoWaitSec) {
    return { retry: true, delayMs: err.retryAfterSec === 0 ? state.transientDelayMs : Math.ceil(err.retryAfterSec * 1000), dropBrowserSearch: false };
  }
  return { retry: false };
}

/** One chat completion. Throws a GroqError with a clear human message on failure. */
export async function groqChat(
  messages: ChatMsg[],
  opts: { json?: boolean; temperature?: number; signal?: AbortSignal; retryDelayMs?: number; maxAutoWaitSec?: number } = {},
): Promise<string> {
  const route = await groqRouteOrThrow();
  const key = route.secret;
  const model = modelForGroq(messages);
  // Every image source shares the model's limit: the newest images are sent, older ones become a note.
  messages = fitImageBudget(messages, imageLimitFor(model)).messages;
  const netDelayMs = opts.retryDelayMs ?? DEFAULT_NET_RETRY_MS;
  const transientDelayMs = opts.retryDelayMs ?? DEFAULT_TRANSIENT_RETRY_MS;
  const maxAutoWaitSec = opts.maxAutoWaitSec ?? DEFAULT_MAX_AUTO_WAIT_SEC;
  const hasLocalToolHistory = messages.some((m) => m.role === 'tool' || Boolean(m.tool_calls?.length));
  let recoveredOnce = false;

  while (true) {
    opts.signal?.throwIfAborted();
    const body: Record<string, unknown> = {
      model,
      messages,
      temperature: opts.temperature ?? 0.4,
      max_tokens: 6000,
      ...reasoningForGroq(model, opts.json ? 'low' : 'medium'),
    };
    if (opts.json && model === GROQ_MODEL) body.response_format = { type: 'json_object' };

    let res: Response;
    try {
      ({ res } = await fetchWithNetworkRetry(body, route, opts.signal, netDelayMs));
    } catch (err) {
      throw err;
    }

    try {
      if (!res.ok) {
        throw await readHttpGroqError(res, model, key, false, hasLocalToolHistory);
      }
      let data: {
        error?: unknown;
        choices?: { finish_reason?: string; message?: { content?: string }; error?: unknown }[];
      };
      try {
        data = (await res.json()) as typeof data;
      } catch (err) {
        opts.signal?.throwIfAborted();
        const detail = sanitizeGroqErrorText(err instanceof Error ? err.message : String(err), key);
        throw new GroqError(
          `Groq returned a malformed response${detail ? `: ${detail}` : '.'}`,
          { kind: 'stream', transient: true },
        );
      }
      if (data?.error || data?.choices?.[0]?.error) {
        const details = extractGroqErrorDetails(data.error ?? data.choices?.[0]?.error, { secretKey: key });
        throw buildGroqError({ details, model, usedBrowserSearch: false, hasLocalToolHistory, inStream: false });
      }
      const choice = data?.choices?.[0];
      if (choice?.finish_reason !== 'stop') {
        throw new GroqError(
          choice?.finish_reason
            ? `Groq did not finish the reply (stopped with "${choice.finish_reason}").`
            : 'Groq did not finish the reply.',
          { kind: 'stream', transient: choice?.finish_reason === undefined },
        );
      }
      const text = choice.message?.content;
      if (!text) throw new GroqError('Groq returned an empty answer.', { kind: 'empty', transient: true });
      return text;
    } catch (err) {
      const decision = nextSafeRecovery(err, { recoveredOnce, hasBrowserSearch: false, anyEmitted: false, maxAutoWaitSec, transientDelayMs, signal: opts.signal });
      if (!decision.retry) throw err;
      recoveredOnce = true;
      await abortableDelay(decision.delayMs, opts.signal);
    }
  }
}

/** Merge one SSE tool_calls delta into an accumulator (pure, unit-tested). */
export interface ToolAcc {
  id?: string;
  name?: string;
  args: string;
}

export function mergeToolDelta(
  acc: Record<number, ToolAcc>,
  delta: { index: number; id?: string; function?: { name?: string; arguments?: string } } | undefined,
): void {
  if (!delta || typeof delta.index !== 'number') return;
  const cur = acc[delta.index] ?? (acc[delta.index] = { args: '' });
  if (delta.id) cur.id = delta.id;
  if (delta.function?.name) cur.name = delta.function.name;
  if (delta.function?.arguments) cur.args += delta.function.arguments;
}

/** Parse one SSE `data:` payload line (pure): returns null for keep-alives/[DONE]. */
export function parseSseData(line: string): Record<string, unknown> | null {
  if (!line.startsWith('data:')) return null;
  const data = line.slice(5).trim();
  if (!data || data === '[DONE]') return null;
  try {
    return JSON.parse(data) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Why a requested web search did not run in this request. `model_images`: the reply carries an image, and the
 * image model does not accept web search. `error`: the search failed and the reply continued without it.
 */
export type WebSearchSkipReason = 'model_images' | 'error';

export interface StreamResult {
  text: string;
  toolCalls: ToolCall[];
  webSearchSkipped?: boolean;
  webSearchSkipReason?: WebSearchSkipReason;
}

type StreamChoice = {
  finish_reason?: string | null;
  finish_details?: unknown;
  delta?: { content?: string; tool_calls?: Parameters<typeof mergeToolDelta>[1][] };
  error?: unknown;
};

/** Reject the entire batch if even one call is incomplete. Partial calls never reach the app. */
function completeToolCalls(acc: Record<number, ToolAcc>): ToolCall[] {
  const ids = new Set<string>();
  const calls = Object.entries(acc).map(([index, call], i) => {
    let args: unknown;
    try { args = JSON.parse(call.args); } catch { /* checked below */ }
    if (Number(index) !== i || !call.id?.trim() || !call.name?.trim() || ids.has(call.id)
      || !args || typeof args !== 'object' || Array.isArray(args)) {
      throw new GroqError('Groq sent incomplete tool calls. No tools from that response were run.', { kind: 'incomplete', transient: false });
    }
    ids.add(call.id);
    return { id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.args } };
  });
  if (!calls.length) throw new GroqError('Groq did not finish sending its tool calls.', { kind: 'incomplete', transient: false });
  return calls;
}

function streamErrorFromEventData(
  rawData: string,
  opts: { model: string; key: string; usedBrowserSearch: boolean; hasLocalToolHistory: boolean; partialText?: string },
): GroqError {
  const trimmed = rawData.replace(/\n?\[DONE\]$/, '').trim();
  let parsed: unknown = undefined;
  if (trimmed && trimmed !== '[DONE]') {
    try { parsed = JSON.parse(trimmed); } catch { parsed = trimmed; }
  }
  const details = extractGroqErrorDetails(parsed, { secretKey: opts.key });
  return buildGroqError({
    details,
    model: opts.model,
    usedBrowserSearch: opts.usedBrowserSearch,
    hasLocalToolHistory: opts.hasLocalToolHistory,
    inStream: true,
    partialText: opts.partialText,
  });
}

/**
 * Streaming chat completion (SSE). Emits accumulated text via onDelta.
 * With `tools`, returns any tool calls the model requested (after the stream ends).
 */
export async function groqStream(
  messages: ChatMsg[],
  opts: {
    signal?: AbortSignal;
    tools?: ToolDef[];
    deepThinking?: boolean;
    onDelta?: (full: string) => void;
    retryDelayMs?: number;
    maxAutoWaitSec?: number;
  } = {},
): Promise<StreamResult> {
  const route = await groqRouteOrThrow();
  const key = route.secret;
  const model = modelForGroq(messages);
  messages = fitImageBudget(messages, imageLimitFor(model)).messages;
  const requestedTools = opts.tools ?? [];
  const netDelayMs = opts.retryDelayMs ?? DEFAULT_NET_RETRY_MS;
  const transientDelayMs = opts.retryDelayMs ?? DEFAULT_TRANSIENT_RETRY_MS;
  const maxAutoWaitSec = opts.maxAutoWaitSec ?? DEFAULT_MAX_AUTO_WAIT_SEC;
  const hasLocalToolHistory = messages.some((m) => m.role === 'tool' || Boolean(m.tool_calls?.length));

  let currentMessages = messages;
  let currentTools = requestedTools;
  let hasBrowserSearch = toolsForGroq(currentMessages, currentTools).some((tool) => tool.type === 'browser_search');
  let webSearchSkipped = false;
  // A search requested here but dropped because the reply carries an image (the image model does not take it).
  let skipReason: WebSearchSkipReason | undefined;
  const skipped = (): { webSearchSkipped?: true; webSearchSkipReason?: WebSearchSkipReason } =>
    (skipReason ? { webSearchSkipped: true, webSearchSkipReason: skipReason } : {});
  let recoveredOnce = false;

  while (true) {
    opts.signal?.throwIfAborted();
    const body: Record<string, unknown> = {
      model,
      messages: currentMessages,
      stream: true,
      max_tokens: 6000,
      temperature: 0.4,
      ...reasoningForGroq(model, opts.deepThinking ? 'high' : 'medium'),
    };
    const tools = toolsForGroq(currentMessages, currentTools);
    hasBrowserSearch = tools.some((tool) => tool.type === 'browser_search');
    // A search still offered to this round but dropped for the image model (an image was added since the first round).
    if (!hasBrowserSearch && currentTools.some((tool) => tool.type === 'browser_search')) {
      webSearchSkipped = true;
      skipReason = skipReason ?? 'model_images';
    }
    if (tools.length) body.tools = tools;

    let res: Response;
    try {
      ({ res } = await fetchWithNetworkRetry(body, route, opts.signal, netDelayMs));
    } catch (err) {
      throw err;
    }

    let text = '';
    const toolAcc: Record<number, ToolAcc> = {};
    const hasToolDeltas = () => Object.keys(toolAcc).length > 0;
    const anyEmitted = () => text.length > 0 || hasToolDeltas();

    try {
      if (!res.ok) {
        throw await readHttpGroqError(res, model, key, hasBrowserSearch, hasLocalToolHistory);
      }
      if (!res.body) {
        throw new GroqError('Groq returned no reply stream.', { kind: 'transient', transient: true, usedBrowserSearch: hasBrowserSearch });
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let dataLines: string[] = [];
      let errorEvent = false;
      let reachedDone = false;
      let finishReason: string | undefined;
      let finishDetails: unknown;

      const dispatch = () => {
        const data = dataLines.join('\n').trim();
        dataLines = [];
        const wasErrorEvent = errorEvent;
        errorEvent = false;
        if (wasErrorEvent) {
          throw streamErrorFromEventData(data, {
            model,
            key,
            usedBrowserSearch: hasBrowserSearch,
            hasLocalToolHistory,
            partialText: text || undefined,
          });
        }
        if (!data) return;
        if (data === '[DONE]') { reachedDone = true; return; }
        const payload = parseSseData(`data: ${data}`);
        if (!payload || typeof payload !== 'object') {
          throw new GroqError('Groq sent a malformed stream event.', {
            kind: 'stream',
            transient: false,
            usedBrowserSearch: hasBrowserSearch,
            partialText: text || undefined,
          });
        }
        const xgroqError = payload.x_groq && typeof payload.x_groq === 'object'
          ? (payload.x_groq as Record<string, unknown>).error
          : undefined;
        const isTopLevelErrorPayload = !payload.choices && Boolean(payload.message || payload.error_type || payload.failed_generation);
        if (payload.error || xgroqError || isTopLevelErrorPayload) {
          const details = extractGroqErrorDetails(payload.error ?? xgroqError ?? payload, { secretKey: key });
          throw buildGroqError({
            details,
            model,
            usedBrowserSearch: hasBrowserSearch,
            hasLocalToolHistory,
            inStream: true,
            partialText: text || undefined,
          });
        }
        const choice = (payload.choices as StreamChoice[] | undefined)?.[0];
        if (!choice) return; // usage-only event
        if (choice.error) {
          const details = extractGroqErrorDetails(choice.error, { secretKey: key });
          throw buildGroqError({
            details,
            model,
            usedBrowserSearch: hasBrowserSearch,
            hasLocalToolHistory,
            inStream: true,
            partialText: text || undefined,
          });
        }
        if (finishReason) {
          throw new GroqError('Groq sent data after finishing the reply.', { kind: 'stream', transient: false, partialText: text || undefined });
        }
        const delta = choice.delta;
        if (typeof delta?.content === 'string' && delta.content) {
          text += delta.content;
          opts.onDelta?.(text);
        }
        if (delta?.tool_calls) {
          if (!Array.isArray(delta.tool_calls)) {
            throw new GroqError('Groq sent invalid tool calls.', { kind: 'incomplete', transient: false });
          }
          for (const call of delta.tool_calls) {
            if (!call || !Number.isSafeInteger(call.index) || call.index < 0
              || (call.id !== undefined && typeof call.id !== 'string')
              || (call.function?.name !== undefined && typeof call.function.name !== 'string')
              || (call.function?.arguments !== undefined && typeof call.function.arguments !== 'string')) {
              throw new GroqError('Groq sent invalid tool calls.', { kind: 'incomplete', transient: false });
            }
            const previous = toolAcc[call.index];
            if ((call.id && previous?.id && call.id !== previous.id)
              || (call.function?.name && previous?.name && call.function.name !== previous.name)) {
              throw new GroqError('Groq changed a tool call while streaming it.', { kind: 'incomplete', transient: false });
            }
            mergeToolDelta(toolAcc, call);
          }
        }
        if (typeof choice.finish_reason === 'string') finishReason = choice.finish_reason;
        if (choice.finish_details !== undefined) finishDetails = choice.finish_details;
      };

      const processLine = (line: string) => {
        if (!line) { dispatch(); return; }
        if (line.startsWith(':')) return; // SSE comment / keep-alive
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
        } else if (line.startsWith('event:')) {
          if (dataLines.length || errorEvent) dispatch();
          errorEvent = line.slice(6).trim() === 'error';
        }
      };

      try {
        while (!reachedDone) {
          opts.signal?.throwIfAborted();
          let chunk: ReadableStreamReadResult<Uint8Array>;
          try {
            chunk = await reader.read();
          } catch (readErr) {
            opts.signal?.throwIfAborted();
            if (isAbortError(readErr, opts.signal)) throw readErr;
            const detail = sanitizeGroqErrorText(readErr instanceof Error ? readErr.message : String(readErr), key);
            throw new GroqError(
              `The Groq reply stream was interrupted${detail ? `: ${detail}` : ''}. Check your connection and retry.`,
              { kind: 'network', transient: true, usedBrowserSearch: hasBrowserSearch, partialText: text || undefined },
            );
          }
          const { done, value } = chunk;
          if (done) {
            // EOF may follow the last marker without a trailing newline.
            buf += decoder.decode();
            if (buf) processLine(buf.replace(/\r$/, ''));
            if (!reachedDone) dispatch();
            break;
          }
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const line of lines) {
            processLine(line.replace(/\r$/, ''));
            if (reachedDone) break;
          }
        }
      } finally {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }

      opts.signal?.throwIfAborted();
      if (finishReason === 'error') {
        const details = extractGroqErrorDetails(finishDetails, { secretKey: key });
        throw buildGroqError({
          details,
          model,
          usedBrowserSearch: hasBrowserSearch,
          hasLocalToolHistory,
          inStream: true,
          partialText: text || undefined,
        });
      }
      if (finishReason === 'length') {
        throw new GroqError('Groq cut the reply short at its output limit.', { kind: 'length', transient: false, partialText: text || undefined });
      }
      if (finishReason === 'content_filter') {
        throw new GroqError('Groq filtered the reply before it finished.', { kind: 'filtered', transient: false, partialText: text || undefined });
      }
      if (!reachedDone || !finishReason) {
        throw new GroqError('The Groq stream ended before the reply finished.', {
          kind: 'stream',
          transient: !anyEmitted(),
          usedBrowserSearch: hasBrowserSearch,
          partialText: text || undefined,
        });
      }
      if (finishReason === 'tool_calls') {
        const toolCalls = completeToolCalls(toolAcc);
        return { text, toolCalls, ...skipped() };
      }
      if (finishReason !== 'stop' || hasToolDeltas()) {
        throw new GroqError('Groq did not complete the reply in a supported way. No unfinished tools were run.', {
          kind: 'incomplete',
          transient: false,
          partialText: text || undefined,
        });
      }
      if (!text.trim()) {
        throw new GroqError('Groq returned an empty reply. Try again.', {
          kind: 'empty',
          transient: true,
          usedBrowserSearch: hasBrowserSearch,
        });
      }
      return { text, toolCalls: [], ...skipped() };
    } catch (err) {
      const decision = nextSafeRecovery(err, {
        recoveredOnce,
        hasBrowserSearch,
        anyEmitted: anyEmitted(),
        maxAutoWaitSec,
        transientDelayMs,
        signal: opts.signal,
      });
      if (!decision.retry) throw err;
      recoveredOnce = true;
      if (decision.dropBrowserSearch) {
        currentTools = currentTools.filter((tool) => tool.type !== 'browser_search');
        currentMessages = disableWebSearchInMessages(currentMessages);
        hasBrowserSearch = false;
        webSearchSkipped = true;
        skipReason = 'error';
      }
      await abortableDelay(decision.delayMs, opts.signal);
    }
  }
}

export interface ArrangedGuide {
  title: string;
  sections: { title: string; body: string }[];
}

/**
 * Ask Groq to split a pasted walkthrough into per-task sections.
 * Returns null on any failure (caller falls back to the built-in splitter).
 */
export async function arrangeGuide(raw: string, taskTitles: string[]): Promise<ArrangedGuide | null> {
  if (!groqReady() || raw.trim().length < 20) return null;
  try {
    const text = await groqChat(
      [
        {
          role: 'system',
          content:
            'You arrange step-by-step day guides for a freelance sprint app. ' +
            'Split the user\'s walkthrough into JSON: {"title": string, "sections": [{"title": string, "body": string}]}. ' +
            'Rules: keep the original wording VERBATIM inside each body (markdown: **bold**, `code`, - lists, > quotes, - [ ] checkboxes, --- separators). ' +
            'One section per task (titles like "TASK 1 · …"), plus a "… CHECKLIST" section if present, plus an intro section if there is text before the first task. ' +
            'The day title goes in "title". Output JSON only.',
        },
        {
          role: 'user',
          content: `Plan task titles for this day (use them to name sections when they match):\n${taskTitles.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n\n---\n\n${raw.slice(0, 12000)}`,
        },
      ],
      { json: true, temperature: 0.2 },
    );
    const parsed = JSON.parse(text) as ArrangedGuide;
    if (!parsed || !Array.isArray(parsed.sections) || parsed.sections.length === 0) return null;
    const sections = parsed.sections
      .filter((s) => s && typeof s.title === 'string' && typeof s.body === 'string')
      .map((s) => ({ title: s.title.trim(), body: s.body }));
    if (sections.length === 0) return null;
    return { title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : 'Guide', sections };
  } catch {
    return null;
  }
}
