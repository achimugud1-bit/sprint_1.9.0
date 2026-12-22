/**
 * Groq assistant — optional, online-only. The app stays fully offline without a key.
 * Key lives only in this device's localStorage (never in the bundle).
 *
 * Routing: text-only chats → GPT-OSS 120B; messages that carry images → Qwen 3.8
 * (multimodal, same Groq key).
 */

const LS_KEY = 'sc.groq.key';
export const GROQ_MODEL = 'openai/gpt-oss-120b';       // replies & chats
export const GROQ_VISION_MODEL = 'qwen/qwen3.8-27b';   // image understanding
export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GROQ_CONSOLE = 'https://console.groq.com/keys';

export function getGroqKey(): string {
  try { return localStorage.getItem(LS_KEY) || ''; } catch { return ''; }
}

export function saveGroqKey(key: string): void {
  localStorage.setItem(LS_KEY, key.trim());
}

export function clearGroqKey(): void {
  localStorage.removeItem(LS_KEY);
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

function hasImage(messages: ChatMsg[]): boolean {
  return messages.some(
    (m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'),
  );
}

/** One chat completion. Throws an Error with a human message on failure. */
export async function groqChat(
  messages: ChatMsg[],
  opts: { json?: boolean; temperature?: number; signal?: AbortSignal } = {},
): Promise<string> {
  const key = getGroqKey();
  if (!key) throw new Error('No Groq key yet — add it in Settings → Groq AI.');
  const model = hasImage(messages) ? GROQ_VISION_MODEL : GROQ_MODEL;
  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: opts.temperature ?? 0.4,
    max_tokens: 6000,
  };
  if (opts.json && !hasImage(messages)) body.response_format = { type: 'json_object' };

  const doFetch = () =>
    fetch(GROQ_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: opts.signal,
    });

  let res: Response;
  try {
    try {
      res = await doFetch();
    } catch {
      opts.signal?.throwIfAborted();
      // transient blip — wait briefly and try once more before giving up
      await new Promise((r) => setTimeout(r, 1200));
      opts.signal?.throwIfAborted();
      res = await doFetch();
    }
  } catch (e) {
    opts.signal?.throwIfAborted();
    const cause =
      e instanceof Error && e.cause
        ? String((e.cause as { message?: string; code?: string }).message ?? e.cause)
        : e instanceof Error
          ? e.message
          : '';
    throw new Error(
      `Can't reach Groq (${cause || 'connection failed'}). ` +
      'Check you are online and retry. If it keeps happening, allow this site in your ' +
      'browser shield (Brave: tap the lion icon → allow) — it must reach api.groq.com.',
    );
  }
  if (res.status === 401) throw new Error('Groq key rejected — check it in Settings → Groq AI.');
  if (res.status === 429) throw new Error('Groq rate limit reached — wait a moment and retry.');
  if (res.status === 404) throw new Error(`Model unavailable right now (${model}) — try again shortly.`);
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`Groq error ${res.status}: ${t.slice(0, 160)}`);
  }
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error('Groq returned an empty answer.');
  return text;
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

export interface StreamResult {
  text: string;
  toolCalls: ToolCall[];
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
    onDelta?: (full: string) => void;
  } = {},
): Promise<StreamResult> {
  const key = getGroqKey();
  if (!key) throw new Error('No Groq key yet — add it in Settings → Groq AI.');
  const model = hasImage(messages) ? GROQ_VISION_MODEL : GROQ_MODEL;
  const body: Record<string, unknown> = {
    model,
    messages,
    stream: true,
    max_tokens: 6000,
    temperature: 0.4,
  };
  if (opts.tools && opts.tools.length) body.tools = opts.tools;

  let res: Response;
  try {
    try {
      res = await fetch(GROQ_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: opts.signal,
      });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      await new Promise((r) => setTimeout(r, 1200));
      res = await fetch(GROQ_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: opts.signal,
      });
    }
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new Error(
      "Can't reach Groq (connection failed). Check you are online and retry. " +
      'If it keeps happening, allow this site in your browser shield (Brave: lion icon → allow).',
    );
  }
  if (res.status === 401) throw new Error('Groq key rejected — check it in Settings → Groq AI.');
  if (res.status === 429) throw new Error('Groq rate limit reached — wait a moment and retry.');
  if (res.status === 404) throw new Error(`Model unavailable right now (${model}) — try again shortly.`);
  if (!res.ok || !res.body) {
    const t = await res.text().catch(() => '');
    throw new Error(`Groq error ${res.status}: ${t.slice(0, 160)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let text = '';
  const toolAcc: Record<number, ToolAcc> = {};

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const payload = parseSseData(line);
      if (!payload) continue;
      const choices = payload.choices as { delta?: { content?: string; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[] | undefined;
      const delta = choices?.[0]?.delta;
      if (delta?.content) {
        text += delta.content;
        opts.onDelta?.(text);
      }
      if (delta?.tool_calls) {
        for (const tc of delta.tool_calls) mergeToolDelta(toolAcc, tc);
      }
    }
  }

  const toolCalls: ToolCall[] = Object.values(toolAcc)
    .filter((t) => t.id && t.name)
    .map((t) => ({ id: t.id!, type: 'function' as const, function: { name: t.name!, arguments: t.args } }));
  return { text, toolCalls };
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
  if (!getGroqKey() || raw.trim().length < 20) return null;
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
