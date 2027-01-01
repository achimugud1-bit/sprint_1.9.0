/**
 * One image budget for every source in a request: attached images, screenshots from the hosted browser, and any
 * other image parts. The selected model's limit applies to the combined total, not to each source on its own.
 * Pure: no network, no storage.
 */

/** The Groq model that carries images (Qwen 3.8, preview). Its docs list at most 3 input images per request. */
export const GROQ_VISION_MODEL_ID = 'qwen/qwen3.8-27b';
/** Source: console.groq.com/docs/model/qwen/qwen3.8-27b (checked in Phase 0). */
export const QWEN_IMAGE_LIMIT = 3;

const IMAGE_LIMITS: Readonly<Record<string, number>> = {
  [GROQ_VISION_MODEL_ID]: QWEN_IMAGE_LIMIT,
};

/** Images one request to this model may carry. A model with no entry takes no images. */
export function imageLimitFor(model: string): number {
  return IMAGE_LIMITS[model] ?? 0;
}

export function omittedImageNote(limit: number): string {
  return `[An earlier image was left out: the model accepts up to ${limit} images in one request. The newest images were kept.]`;
}

type Part = { type: string; text?: string; image_url?: unknown };
type Msg = { role: string; content: string | Part[] };

export interface ImageBudgetResult<M> {
  messages: M[];
  /** How many image parts were replaced by a note. Zero when the request already fits. */
  omitted: number;
}

/**
 * Keeps the newest `limit` image parts across all messages, in message order, and replaces the older ones with a
 * short text note. Messages without images are returned as they are, and the input is never changed.
 */
export function fitImageBudget<M extends Msg>(messages: readonly M[], limit: number): ImageBudgetResult<M> {
  const total = messages.reduce((count, m) => (Array.isArray(m.content)
    ? count + m.content.filter((p) => p.type === 'image_url').length : count), 0);
  if (total <= limit) return { messages: [...messages], omitted: 0 };

  let keep = Math.max(0, limit);
  let omitted = 0;
  const note = omittedImageNote(limit);
  // Walk from the newest message to the oldest, so the newest images are the ones kept.
  const out: M[] = messages.map((m) => m);
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!Array.isArray(m.content)) continue;
    let changed = false;
    const parts = m.content.slice().reverse().map((part) => {
      if (part.type !== 'image_url') return part;
      if (keep > 0) { keep--; return part; }
      omitted++;
      changed = true;
      return { type: 'text', text: note } as Part;
    }).reverse();
    if (changed) out[i] = { ...m, content: parts };
  }
  return { messages: out, omitted };
}
