// Client side of the per-user AI key slots (Phase 5). The browser sends a key once to the browser service,
// which encrypts it. After that the browser holds only masked metadata (provider, model, last four characters).
// Chat requests go through the service, which adds the key on the server. Keys never sit in localStorage,
// IndexedDB, chat history, or logs. This module keeps no network or Supabase import at load time, so the pure
// logic can be tested without a browser.
import { useSyncExternalStore } from 'react';

export const AI_SLOT_COUNT = 4;
export const LEGACY_GROQ_KEY_STORAGE = 'sc.groq.key';

export type AiProviderId = 'groq';

export const AI_PROVIDERS: Record<AiProviderId, { label: string; textModels: readonly string[]; defaultTextModel: string; consoleUrl: string }> = {
  groq: {
    label: 'Groq',
    textModels: ['openai/gpt-oss-120b'],
    defaultTextModel: 'openai/gpt-oss-120b',
    consoleUrl: 'https://console.groq.com/keys',
  },
};

export type AiSlot = {
  slot: number;
  configured: boolean;
  provider: AiProviderId | null;
  model: string | null;
  keyMasked: string | null;
  updatedAt: string | null;
};

export type AiSlotErrorCode = 'not_configured' | 'not_signed_in' | 'unreachable' | 'failed' | string;

export class AiSlotError extends Error {
  readonly code: AiSlotErrorCode;
  readonly status: number;
  constructor(code: AiSlotErrorCode, message: string, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export type GroqRoute = { ok: true; url: string; headers: Record<string, string>; secret: string };
export type GroqRouteFailure = { ok: false; reason: 'not_signed_in' | 'no_key' | 'not_configured' };

let slotCache: AiSlot[] | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function cachedAiSlots(): AiSlot[] | null {
  return slotCache;
}

export function hasGroqSlot(slots: readonly AiSlot[] | null | undefined): boolean {
  return Boolean(slots?.some((slot) => slot.configured && slot.provider === 'groq'));
}

/** True when a Groq key is saved in a slot. Based on the last list loaded from the service. */
export function groqReady(): boolean {
  return hasGroqSlot(slotCache);
}

/** The slot chat uses: the lowest-numbered configured Groq slot. Routing across slots is not in this phase. */
export function primaryGroqSlot(slots: readonly AiSlot[] | null | undefined): AiSlot | undefined {
  return slots?.filter((slot) => slot.configured && slot.provider === 'groq').sort((a, b) => a.slot - b.slot)[0];
}

export function useAiSlots(): AiSlot[] | null {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => slotCache,
    () => null,
  );
}

function serviceBase(): string {
  const value = (import.meta as unknown as { env?: { VITE_BROWSER_SERVICE_URL?: string } }).env?.VITE_BROWSER_SERVICE_URL;
  return value?.trim().replace(/\/$/, '') ?? '';
}

async function signedInCredential(): Promise<{ base: string; headers: Record<string, string>; secret: string }> {
  const base = serviceBase();
  if (!base) throw new AiSlotError('not_configured', 'The AI key service is not set up for this app yet.');
  const { getBrowserServiceCredential } = await import('./supabase');
  let credential: Awaited<ReturnType<typeof getBrowserServiceCredential>>;
  try {
    credential = await getBrowserServiceCredential();
  } catch {
    throw new AiSlotError('not_signed_in', 'Sign in to cloud sync to use your AI keys.');
  }
  return {
    base,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${credential.accessToken}`,
      'x-supabase-project': credential.projectUrl,
      'x-supabase-anon-key': credential.anonKey,
    },
    secret: credential.accessToken,
  };
}

export async function callService<T>(method: 'GET' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const credential = await signedInCredential();
  let response: Response;
  try {
    response = await fetch(`${credential.base}${path}`, {
      method,
      headers: credential.headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new AiSlotError('unreachable', 'The AI key service did not respond. Try again.');
  }
  const data = (await response.json().catch(() => ({}))) as { error?: string; code?: string } & T;
  if (!response.ok) {
    throw new AiSlotError(data.code ?? 'failed', data.error ?? 'The AI key request failed.', response.status);
  }
  return data;
}

/** Loads the four slots (masked). Clears the cache when the user is signed out. */
export async function refreshAiSlots(): Promise<AiSlot[]> {
  try {
    const { slots } = await callService<{ slots: AiSlot[] }>('GET', '/api/ai/slots');
    slotCache = slots;
    notify();
    return slots;
  } catch (error) {
    if (error instanceof AiSlotError && error.code === 'not_signed_in') {
      slotCache = null;
      notify();
    }
    throw error;
  }
}

export async function saveAiSlot(slot: number, input: { provider: AiProviderId; model: string; apiKey?: string }): Promise<AiSlot> {
  const saved = await callService<AiSlot & { error?: string }>('PUT', `/api/ai/slots/${slot}`, input);
  await refreshAiSlots();
  return saved;
}

export async function removeAiSlot(slot: number): Promise<void> {
  await callService('DELETE', `/api/ai/slots/${slot}`);
  await refreshAiSlots();
}

/** Where a Groq chat request goes. The key stays on the server; the access token is only used for sanitizing errors. */
let routeForTesting: GroqRoute | GroqRouteFailure | null = null;

/** Test seam only: replaces the chat route so offline tests can exercise the Groq client. The app never calls it. */
export function setGroqRouteForTesting(route: GroqRoute | GroqRouteFailure | null): void {
  routeForTesting = route;
}

export async function groqChatRoute(): Promise<GroqRoute | GroqRouteFailure> {
  if (routeForTesting) return routeForTesting;
  let slots = slotCache;
  if (!slots) {
    try {
      slots = await refreshAiSlots();
    } catch (error) {
      if (error instanceof AiSlotError && error.code === 'not_signed_in') return { ok: false, reason: 'not_signed_in' };
      if (error instanceof AiSlotError && error.code === 'not_configured') return { ok: false, reason: 'not_configured' };
      return { ok: false, reason: 'no_key' };
    }
  }
  const primary = primaryGroqSlot(slots);
  if (!primary) return { ok: false, reason: 'no_key' };
  const credential = await signedInCredential().catch(() => null);
  if (!credential) return { ok: false, reason: 'not_signed_in' };
  return {
    ok: true,
    url: `${credential.base}/api/ai/groq/chat?slot=${primary.slot}`,
    headers: credential.headers,
    secret: credential.secret,
  };
}

export const LEGACY_MIGRATION_TEXT = {
  kept: 'Your Groq key from this browser could not be moved because all four slots are full. Remove a slot in Settings → Groq AI, then open Settings again to move it.',
  failed: 'Your Groq key from this browser could not be saved to your account yet, so it was kept here. Check your connection and open Settings → Groq AI to try again.',
} as const;

export type LegacyMigrationPlan = { action: 'none' } | { action: 'save'; slot: number } | { action: 'keep' };

/** Decides where an old browser-stored Groq key goes. Pure, so it can be tested without a network. */
export function planLegacyGroqMigration(legacyKey: string, slots: readonly AiSlot[]): LegacyMigrationPlan {
  if (!legacyKey.trim()) return { action: 'none' };
  const free = slots.filter((slot) => !slot.configured).sort((a, b) => a.slot - b.slot)[0];
  return free ? { action: 'save', slot: free.slot } : { action: 'keep' };
}

function readLegacyKey(): string {
  try { return (globalThis.localStorage?.getItem(LEGACY_GROQ_KEY_STORAGE) ?? '').trim(); } catch { return ''; }
}

function clearLegacyKey(): void {
  try { globalThis.localStorage?.removeItem(LEGACY_GROQ_KEY_STORAGE); } catch { /* nothing to clear */ }
}

let migrating: Promise<LegacyMigrationResult> | null = null;
export type LegacyMigrationResult = 'none' | 'migrated' | 'kept' | 'failed' | 'signed_out';

/**
 * Moves a Groq key that an earlier version kept in this browser into the first free slot. The browser copy
 * is removed only after the server confirms the same masked suffix. Any failure keeps the browser copy.
 */
export function migrateLegacyGroqKey(): Promise<LegacyMigrationResult> {
  if (!migrating) {
    migrating = (async (): Promise<LegacyMigrationResult> => {
      const legacy = readLegacyKey();
      if (!legacy) return 'none';
      let slots: AiSlot[];
      try {
        slots = await refreshAiSlots();
      } catch (error) {
        return error instanceof AiSlotError && error.code === 'not_signed_in' ? 'signed_out' : 'failed';
      }
      const plan = planLegacyGroqMigration(legacy, slots);
      if (plan.action === 'keep') return 'kept';
      if (plan.action === 'none') return 'none';
      try {
        await saveAiSlot(plan.slot, { provider: 'groq', model: AI_PROVIDERS.groq.defaultTextModel, apiKey: legacy });
      } catch {
        return 'failed';
      }
      const confirmed = cachedAiSlots()?.find((slot) => slot.slot === plan.slot);
      if (!confirmed?.configured || confirmed.keyMasked !== `••••${legacy.slice(-4)}`) return 'failed';
      clearLegacyKey();
      return 'migrated';
    })().finally(() => { migrating = null; });
  }
  return migrating;
}

/** Whether an old browser-stored key still exists (for the Settings notice). */
export function hasLegacyGroqKeyInBrowser(): boolean {
  return readLegacyKey().length > 0;
}
