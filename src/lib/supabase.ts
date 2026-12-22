import { createClient, SupabaseClient } from '@supabase/supabase-js';

/** Supabase is optional: without URL/key the app runs fully offline. */

const LS_URL = 'sc.supabase.url';
const LS_KEY = 'sc.supabase.key';

let client: SupabaseClient | null = null;
let clientSig = '';

function config(): { url: string; key: string } {
  const envUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const envKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (envUrl && envKey) return { url: envUrl, key: envKey };
  return {
    url: localStorage.getItem(LS_URL) || '',
    key: localStorage.getItem(LS_KEY) || '',
  };
}

export function isConfigured(): boolean {
  const { url, key } = config();
  return Boolean(url && key);
}

export function getSupabase(): SupabaseClient | null {
  if (!isConfigured()) return null;
  const { url, key } = config();
  const sig = url + '|' + key;
  if (!client || clientSig !== sig) {
    client = createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } });
    clientSig = sig;
  }
  return client;
}

export function saveSupabase(url: string, key: string): void {
  localStorage.setItem(LS_URL, url.trim());
  localStorage.setItem(LS_KEY, key.trim());
  client = null;
  clientSig = '';
}

export function clearSupabase(): void {
  localStorage.removeItem(LS_URL);
  localStorage.removeItem(LS_KEY);
  client = null;
  clientSig = '';
}

export async function currentUserId(): Promise<string | null> {
  const sb = getSupabase();
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data.session?.user.id ?? null;
}

/* ── auth: sync (flush/pull) only runs while a user session exists ── */

export async function signInWithEmail(email: string, password: string): Promise<string | null> {
  const sb = getSupabase();
  if (!sb) return 'Cloud sync is not configured yet.';
  const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
  return error ? error.message : null;
}

/** Returns null on immediate success, 'confirm' when email confirmation is required, or an error message. */
export async function signUpWithEmail(email: string, password: string): Promise<string | null | 'confirm'> {
  const sb = getSupabase();
  if (!sb) return 'Cloud sync is not configured yet.';
  const { data, error } = await sb.auth.signUp({ email: email.trim(), password });
  if (error) return error.message;
  return data.session ? null : 'confirm';
}

export async function signOutNow(): Promise<void> {
  const sb = getSupabase();
  if (sb) await sb.auth.signOut();
}

/** Subscribes to auth state; fires immediately with the current session. */
export function onAuthChange(cb: (email: string | null, uid: string | null) => void): () => void {
  const sb = getSupabase();
  if (!sb) return () => {};
  const { data } = sb.auth.onAuthStateChange((_event, session) => {
    cb(session?.user.email ?? null, session?.user.id ?? null);
  });
  return () => data.subscription.unsubscribe();
}
