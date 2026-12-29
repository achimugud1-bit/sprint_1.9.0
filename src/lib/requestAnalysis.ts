// What the classifier understood about the latest request: the mode, whether the request has several steps,
// and what essential detail is missing. Extra fields are allowed here; the strict mode-only parser in artifacts.ts
// stays as it is for its own tests.
import { parseMode, type ChatMode } from './artifacts.ts';

export interface RequestAnalysis {
  mode: ChatMode;
  /** complex: several steps, several changes, or a browser task that needs investigation before it can be planned. */
  complexity: 'simple' | 'complex';
  /** Essential details the recent dialogue does not give. Empty when the intent is clear enough to act on. */
  missing: string[];
}

export const MAX_MISSING = 3;
const MODES: readonly ChatMode[] = ['chat', 'answer', 'action', 'unclear'];
const KNOWN_KEYS: ReadonlySet<string> = new Set(['mode', 'complexity', 'missing']);

/** Read the classifier's JSON. Returns null when the mode is missing or not one the app knows. */
export function parseRequest(raw: string): RequestAnalysis | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  // Unknown keys make the reply malformed: a reply the strict parser rejects is never an action here either.
  if (Object.keys(record).some((key) => !KNOWN_KEYS.has(key))) return null;
  if (typeof record.mode !== 'string' || !MODES.includes(record.mode as ChatMode)) return null;
  const missing = Array.isArray(record.missing)
    ? record.missing
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.replace(/\s+/g, ' ').trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, MAX_MISSING)
    : [];
  return {
    mode: record.mode as ChatMode,
    complexity: record.complexity === 'complex' ? 'complex' : 'simple',
    missing,
  };
}

/**
 * Read the classifier reply. A reply with only the known keys is read in full. Anything else falls back to the
 * strict mode-only parser (the same rule the app used before), so malformed replies are still never actions.
 */
export function readRequest(raw: string): RequestAnalysis | null {
  const full = parseRequest(raw);
  if (full) return full;
  const mode = parseMode(raw, true);
  return mode ? { mode, complexity: 'simple', missing: [] } : null;
}
