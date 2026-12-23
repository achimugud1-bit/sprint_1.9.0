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

/** One chat completion. Throws an Error with a human message on failure. */
export async function groqChat(
  messages: ChatMsg[],
  opts: { json?: boolean; temperature?: number; signal?: AbortSignal } = {},
): Promise<string> {
  const key = getGroqKey();
  if (!key) throw new Error('No Groq key yet — add it in Settings → Groq AI.');
  const model = modelForGroq(messages);
  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: opts.temperature ?? 0.4,
    max_tokens: 6000,
    ...reasoningForGroq(model, opts.json ? 'low' : 'medium'),
  };
  if (opts.json && model === GROQ_MODEL) body.response_format = { type: 'json_object' };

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
  } catch {
    opts.signal?.throwIfAborted();
    throw new Error(
      "Can't reach Groq (connection failed). " +
      'Check you are online and retry. If it keeps happening, allow this site in your ' +
      'browser shield (Brave: tap the lion icon → allow) — it must reach api.groq.com.',
    );
  }
  if (res.status === 401) throw new Error('Groq key rejected — check it in Settings → Groq AI.');
  if (res.status === 429) throw new Error('Groq rate limit reached — wait a moment and retry.');
  if (res.status === 404) throw new Error(`Model unavailable right now (${model}) — try again shortly.`);
  if (!res.ok) {
    throw new Error(`Groq rejected the request (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as { choices?: { finish_reason?: string; message?: { content?: string } }[] };
  const choice = data.choices?.[0];
  if (choice?.finish_reason !== 'stop') throw new Error('Groq did not finish the reply.');
  const text = choice.message?.content;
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

type StreamChoice = {
  finish_reason?: string | null;
  delta?: { content?: string; tool_calls?: Parameters<typeof mergeToolDelta>[1][] };
};

/** Reject the entire batch if even one call is incomplete. Partial calls never reach the app. */
function completeToolCalls(acc: Record<number, ToolAcc>): ToolCall[] {
  const ids = new Set<string>();
  const calls = Object.entries(acc).map(([index, call], i) => {
    let args: unknown;
    try { args = JSON.parse(call.args); } catch { /* checked below */ }
    if (Number(index) !== i || !call.id?.trim() || !call.name?.trim() || ids.has(call.id)
      || !args || typeof args !== 'object' || Array.isArray(args)) {
      throw new Error('Groq sent incomplete tool calls. No tools from that response were run.');
    }
    ids.add(call.id);
    return { id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.args } };
  });
  if (!calls.length) throw new Error('Groq did not finish sending its tool calls.');
  return calls;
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
  } = {},
): Promise<StreamResult> {
  const key = getGroqKey();
  if (!key) throw new Error('No Groq key yet — add it in Settings → Groq AI.');
  const model = modelForGroq(messages);
  const body: Record<string, unknown> = {
    model,
    messages,
    stream: true,
    max_tokens: 6000,
    temperature: 0.4,
    ...reasoningForGroq(model, opts.deepThinking ? 'high' : 'medium'),
  };
  const tools = toolsForGroq(messages, opts.tools ?? []);
  if (tools.length) body.tools = tools;

  let res: Response;
  try {
    try {
      res = await fetch(GROQ_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: opts.signal,
      });
    } catch {
      opts.signal?.throwIfAborted();
      await new Promise((r) => setTimeout(r, 1200));
      opts.signal?.throwIfAborted();
      res = await fetch(GROQ_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: opts.signal,
      });
    }
  } catch {
    opts.signal?.throwIfAborted();
    throw new Error(
      "Can't reach Groq (connection failed). Check you are online and retry. " +
      'If it keeps happening, allow this site in your browser shield (Brave: lion icon → allow).',
    );
  }
  if (res.status === 401) throw new Error('Groq key rejected — check it in Settings → Groq AI.');
  if (res.status === 429) throw new Error('Groq rate limit reached — wait a moment and retry.');
  if (res.status === 404) throw new Error(`Model unavailable right now (${model}) — try again shortly.`);
  if (!res.ok) throw new Error(`Groq rejected the request (HTTP ${res.status}).`);
  if (!res.body) throw new Error('Groq returned no reply stream.');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let dataLines: string[] = [];
  let errorEvent = false;
  let reachedDone = false;
  let finishReason: string | undefined;
  let text = '';
  const toolAcc: Record<number, ToolAcc> = {};

  const dispatch = () => {
    const data = dataLines.join('\n').trim();
    dataLines = [];
    if (errorEvent) throw new Error('Groq reported an error during the reply.');
    if (!data) return;
    if (data === '[DONE]') { reachedDone = true; return; }
    const payload = parseSseData(`data: ${data}`);
    if (!payload || typeof payload !== 'object') throw new Error('Groq sent a malformed stream event.');
    if (payload.error) throw new Error('Groq reported an error during the reply.');
    const choice = (payload.choices as StreamChoice[] | undefined)?.[0];
    if (!choice) return; // usage-only event
    if (finishReason) throw new Error('Groq sent data after finishing the reply.');
    const delta = choice.delta;
    if (typeof delta?.content === 'string' && delta.content) {
      text += delta.content;
      opts.onDelta?.(text);
    }
    if (delta?.tool_calls) {
      if (!Array.isArray(delta.tool_calls)) throw new Error('Groq sent invalid tool calls.');
      for (const call of delta.tool_calls) {
        if (!call || !Number.isSafeInteger(call.index) || call.index < 0
          || (call.id !== undefined && typeof call.id !== 'string')
          || (call.function?.name !== undefined && typeof call.function.name !== 'string')
          || (call.function?.arguments !== undefined && typeof call.function.arguments !== 'string')) {
          throw new Error('Groq sent invalid tool calls.');
        }
        const previous = toolAcc[call.index];
        if ((call.id && previous?.id && call.id !== previous.id)
          || (call.function?.name && previous?.name && call.function.name !== previous.name)) {
          throw new Error('Groq changed a tool call while streaming it.');
        }
        mergeToolDelta(toolAcc, call);
      }
    }
    if (typeof choice.finish_reason === 'string') finishReason = choice.finish_reason;
  };

  const processLine = (line: string) => {
    if (!line) { dispatch(); errorEvent = false; }
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    else if (line.startsWith('event:')) errorEvent = line.slice(6).trim() === 'error';
  };

  try {
    while (!reachedDone) {
      opts.signal?.throwIfAborted();
      const { done, value } = await reader.read();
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
  if (finishReason === 'length') throw new Error('Groq cut the reply short at its output limit.');
  if (finishReason === 'content_filter') throw new Error('Groq filtered the reply before it finished.');
  if (!reachedDone || !finishReason) throw new Error('The Groq stream ended before the reply finished.');
  if (finishReason === 'tool_calls') return { text, toolCalls: completeToolCalls(toolAcc) };
  if (finishReason !== 'stop' || Object.keys(toolAcc).length) {
    throw new Error('Groq did not complete the reply in a supported way. No unfinished tools were run.');
  }
  return { text, toolCalls: [] };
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
