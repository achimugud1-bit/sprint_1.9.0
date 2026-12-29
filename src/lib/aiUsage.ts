// Usage and routing status for Settings (Phase 6). The service sends counts and labels only: no prompts, no keys.
// Token counts are the provider's own. Costs are estimates at list price and are labelled that way.
import { callService } from './aiSlots';

export type UsageRoute = { slot: number; provider: string; model: string; reason: string };
export type UsageRecent = {
  at: string;
  slot: number | null;
  provider: string | null;
  model: string | null;
  outcome: string;
  fallbackFrom: string | null;
  tokenSource: string;
};
export type AiUsageSummary = {
  day: string;
  resetAt: string;
  requests: number;
  okRequests: number;
  failures: number;
  fallbacks: number;
  blocked: number;
  tokens: { promptReported: number; completionReported: number; reportedReplies: number; unreportedReplies: number };
  estimatedCostUsd: number | null;
  pricedReplies: number;
  limits: { dailyRequests: number | null; dailyCostUsd: number | null };
  warnings: string[];
  routing: { primary: UsageRoute | null; candidates: UsageRoute[]; rejected: { slot: number; provider: string; reason: string }[]; note: string | null };
  cooldowns: { provider: string; untilIso: string; reason: string | null }[];
  recent: UsageRecent[];
  inFlight: number;
};

export const OUTCOME_LABELS: Record<string, string> = {
  ok: 'answered',
  rate_limit: 'rate limited',
  auth: 'key rejected',
  invalid_model: 'model not available',
  outage: 'provider outage',
  timeout: 'timed out',
  network: 'connection failed',
  request: 'request refused',
  other: 'error',
  aborted: 'stopped',
  blocked_limit: 'blocked by daily limit',
  blocked_cooldown: 'blocked while cooling down',
};

const PROVIDER_NAMES: Record<string, string> = { groq: 'Groq' };

export function providerName(id: string | null | undefined): string {
  if (!id) return 'no provider';
  return PROVIDER_NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
}

export function outcomeLabel(outcome: string): string {
  return OUTCOME_LABELS[outcome] ?? outcome;
}

/** A plain sentence for a reply that came from a fallback provider. Null when no fallback happened. */
export function fallbackSentence(row: UsageRecent): string | null {
  if (!row.fallbackFrom || row.outcome !== 'ok') return null;
  return `Answered by ${providerName(row.provider)} because ${providerName(row.fallbackFrom)} could not answer.`;
}

export function formatUsd(value: number | null): string {
  if (value === null) return 'not priced yet';
  return value < 0.001 ? `$${value.toFixed(6)}` : `$${value.toFixed(4)}`;
}

export function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

/** Parses a limit typed in Settings. Empty means no limit. Ranges match the service. */
export function parseLimitInput(text: string, kind: 'requests' | 'cost'): number | null | 'invalid' {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const number = Number(trimmed);
  if (!Number.isFinite(number)) return 'invalid';
  if (kind === 'requests') return Number.isInteger(number) && number >= 1 && number <= 100000 ? number : 'invalid';
  return number >= 0.01 && number <= 100000 ? number : 'invalid';
}

export function fetchAiUsage(): Promise<AiUsageSummary> {
  return callService<AiUsageSummary>('GET', '/api/ai/usage');
}

export async function saveAiLimits(input: { dailyRequests: number | null; dailyCostUsd: number | null }): Promise<void> {
  await callService('PUT', '/api/ai/usage/limits', input);
}
