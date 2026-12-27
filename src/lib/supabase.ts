import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { CloudSyncError, requireMatchingOwner, scopeFor, validateCloudConfig, type CloudConfig } from './cloudAuthConfig';
import { db } from './db';

export { CloudSyncError } from './cloudAuthConfig';

const RUNTIME_CONFIG = 'sc.supabase.config';
const LEGACY_URL = 'sc.supabase.url';
const LEGACY_KEY = 'sc.supabase.key';
const LEGACY_UID = 'sc.supabase.uid';
const OWNER = 'cloudSyncOwner';

const STORAGE_ERROR = 'Cloud settings could not be saved or read on this device. Check that app storage is available and try again.';
const SESSION_ERROR = 'Could not verify your cloud session. Check your connection and retry, or sign out and sign in again.';
const STALE_ERROR = 'Your cloud connection changed. Retry with the current project and account.';

export interface CloudSyncContext { client: SupabaseClient; uid: string; scope: string }
type AuthListener = (email: string | null, uid: string | null) => void;
type PasswordRecoveryListener = () => void;
interface Connection {
  config: CloudConfig;
  client: SupabaseClient;
  lifetime: AbortController;
  dataAccess: AbortController;
  authorizedAccess?: AbortSignal;
  uid: string | null | undefined;
  email: string | null;
  listeners: Set<AuthListener>;
  unsubscribe: () => void;
}

let connection: Connection | null = null;
const verifiedContexts = new WeakMap<CloudSyncContext, AbortSignal>();
const configListeners = new Set<() => void>();
const passwordRecoveryListeners = new Set<PasswordRecoveryListener>();
let passwordRecoveryActive = false;

function readConfig(): CloudConfig | null {
  try {
    const runtime = localStorage.getItem(RUNTIME_CONFIG);
    if (runtime !== null) {
      const saved: unknown = JSON.parse(runtime);
      if (saved === null) return null; // clearing also disconnects a build-time default
      if (typeof saved === 'object' && 'url' in saved && 'key' in saved &&
          typeof saved.url === 'string' && typeof saved.key === 'string') {
        return validateCloudConfig(saved.url, saved.key);
      }
      throw new CloudSyncError('configuration', 'Cloud settings are incomplete. Enter the Project URL and public key again.');
    }
    const envUrl = import.meta.env?.VITE_SUPABASE_URL as string | undefined;
    const envKey = import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined;
    // Keep the old build-time precedence until the user explicitly saves runtime settings.
    if (envUrl || envKey) return validateCloudConfig(envUrl ?? '', envKey ?? '');
    const legacyUrl = localStorage.getItem(LEGACY_URL);
    const legacyKey = localStorage.getItem(LEGACY_KEY);
    return legacyUrl === null && legacyKey === null ? null : validateCloudConfig(legacyUrl ?? '', legacyKey ?? '');
  } catch (error) {
    if (error instanceof CloudSyncError) throw error;
    throw new CloudSyncError('configuration', STORAGE_ERROR);
  }
}

export function isConfigured(): boolean {
  try { return readConfig() !== null; } catch { return false; }
}

export function getSupabaseConfigurationError(): string | null {
  try { readConfig(); return null; } catch (error) { return safeMessage(error, STORAGE_ERROR); }
}

export function getSupabaseProjectUrl(): string {
  try { return readConfig()?.url ?? ''; } catch { return ''; }
}

function safeMessage(error: unknown, fallback: string): string {
  return error instanceof CloudSyncError ? error.message : fallback;
}

function sameConfig(a: CloudConfig | null, b: CloudConfig): boolean {
  return a?.url === b.url && a.key === b.key;
}

function disconnect(): void {
  const previous = connection;
  connection = null;
  if (!previous) return;
  previous.lifetime.abort();
  previous.dataAccess.abort();
  previous.unsubscribe();
  void previous.client.auth.stopAutoRefresh().catch(() => {});
  void previous.client.removeAllChannels().catch(() => {});
}

function notifyConfigChange(): void {
  disconnect();
  for (const listener of configListeners) listener();
}

function onStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== RUNTIME_CONFIG && event.key !== LEGACY_URL && event.key !== LEGACY_KEY) return;
  try { if (connection && sameConfig(readConfig(), connection.config)) return; } catch { /* rewire to surface invalid settings */ }
  notifyConfigChange();
}

export function onSupabaseConfigChange(listener: () => void): () => void {
  if (configListeners.size === 0) window.addEventListener('storage', onStorage);
  configListeners.add(listener);
  return () => {
    configListeners.delete(listener);
    if (configListeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

function writeConfig(config: CloudConfig | null, changed = true): void {
  try {
    localStorage.setItem(RUNTIME_CONFIG, JSON.stringify(config));
  } catch {
    throw new CloudSyncError('configuration', STORAGE_ERROR);
  }
  if (changed) notifyConfigChange();
  // Once the atomic setting is stored, the old entries are no longer consulted.
  try { localStorage.removeItem(LEGACY_URL); localStorage.removeItem(LEGACY_KEY); } catch { /* best effort */ }
}

export function saveSupabase(url: string, key: string): void {
  const config = validateCloudConfig(url, key);
  let changed = true;
  try { changed = !sameConfig(readConfig(), config); } catch { /* allow replacing invalid settings */ }
  writeConfig(config, changed);
}

export function clearSupabase(): void {
  writeConfig(null);
}

function assertConnectionCurrent(current: Connection): void {
  if (connection !== current || current.lifetime.signal.aborted || !sameConfig(readConfig(), current.config)) {
    throw new CloudSyncError('stale', STALE_ERROR);
  }
}

function dispatchAuth(current: Connection, listener: AuthListener, email: string | null, uid: string | null): void {
  // Supabase can still hold its auth lock while delivering its notification.
  setTimeout(() => {
    if (connection === current && current.listeners.has(listener)) listener(email, uid);
  }, 0);
}

function setIdentity(current: Connection, uid: string | null, email: string | null): void {
  const changed = current.uid !== uid;
  if (changed && current.uid !== undefined) {
    current.dataAccess.abort();
    current.dataAccess = new AbortController();
  }
  if (!changed && current.email === email) return;
  current.uid = uid;
  current.email = email;
  for (const listener of current.listeners) dispatchAuth(current, listener, email, uid);
}

function getConnection(): Connection | null {
  const config = readConfig();
  if (connection && sameConfig(config, connection.config)) return connection;
  disconnect();
  if (!config) return null;
  const lifetime = new AbortController();
  const current: Connection = {
    config, lifetime, dataAccess: new AbortController(), uid: undefined, email: null,
    listeners: new Set(), unsubscribe: () => {}, client: undefined as unknown as SupabaseClient,
  };
  try {
    // Keep saved sessions from previous versions for standard hosted projects. Custom
    // project domains get their own storage key (not just the first hostname label).
    const storageKey = /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(config.url)
      ? undefined : `sc.supabase.auth:${config.url}`;
    connection = current;
    current.client = createClient(config.url, config.key, {
      auth: { persistSession: true, autoRefreshToken: true, ...(storageKey ? { storageKey } : {}) },
      global: { fetch: async (input, init) => {
        assertConnectionCurrent(current);
        const request = input instanceof Request ? input : undefined;
        const target = new URL(request?.url ?? String(input));
        if (target.origin !== config.url) throw new CloudSyncError('stale', STALE_ERROR);
        const auth = target.pathname.startsWith('/auth/v1/');
        const signal = auth ? lifetime.signal : current.dataAccess.signal;
        if (!auth && (!current.uid || current.authorizedAccess !== signal)) {
          throw new CloudSyncError('session', SESSION_ERROR);
        }
        const options: RequestInit = { ...init, redirect: 'error' };
        // PostgREST data must be fetched from the network, regardless of the project's hostname.
        if (target.pathname === '/rest/v1' || target.pathname.startsWith('/rest/v1/')) options.cache = 'no-store';
        const upstream = init?.signal ?? request?.signal;
        if (!upstream || upstream === signal) return fetch(input, { ...options, signal });
        if (typeof AbortSignal.any === 'function') {
          return fetch(input, { ...options, signal: AbortSignal.any([signal, upstream]) });
        }
        const combined = new AbortController();
        const abort = () => combined.abort();
        if (signal.aborted || upstream.aborted) abort();
        signal.addEventListener('abort', abort, { once: true });
        upstream.addEventListener('abort', abort, { once: true });
        try {
          return await fetch(input, { ...options, signal: combined.signal });
        } finally {
          signal.removeEventListener('abort', abort);
          upstream.removeEventListener('abort', abort);
        }
      } },
    });
    const { data } = current.client.auth.onAuthStateChange((event, session) => {
      if (connection !== current) return;
      setIdentity(current, session?.user.id ?? null, session?.user.email ?? null);
      if (event === 'PASSWORD_RECOVERY') {
        passwordRecoveryActive = true;
        for (const listener of passwordRecoveryListeners) listener();
      }
    });
    current.unsubscribe = () => data.subscription.unsubscribe();
    return current;
  } catch {
    if (connection === current) {
      if (current.client) disconnect();
      else { connection = null; current.lifetime.abort(); }
    }
    throw new CloudSyncError('configuration', 'Could not initialize cloud sync. Check your Project URL and public key.');
  }
}

/** Verify a refreshed session and claim/check the local account before any cloud data access. */
export async function getCloudSyncContext(): Promise<CloudSyncContext | null> {
  const current = getConnection();
  if (!current) return null;
  try {
    const { data: { session }, error } = await current.client.auth.getSession();
    assertConnectionCurrent(current);
    if (error) throw new CloudSyncError('session', SESSION_ERROR);
    if (!session) return null;
    if (current.uid === undefined) setIdentity(current, session.user.id, session.user.email ?? null);
    const signal = current.dataAccess.signal;
    const uid = session.user.id;
    const scope = scopeFor(current.config.url, uid);
    const assertIdentity = () => {
      assertConnectionCurrent(current);
      if (signal.aborted || current.uid !== uid) throw new CloudSyncError('stale', STALE_ERROR);
    };
    assertIdentity();
    const { data, error: userError } = await current.client.auth.getUser();
    assertIdentity();
    if (userError || data.user?.id !== uid) throw new CloudSyncError('session', SESSION_ERROR);
    try {
      // Claiming ownership in a write transaction prevents two open tabs with
      // different accounts from both claiming the same local database.
      await db.transaction('rw', db.kv, async () => {
        const owner = await db.kv.get(OWNER);
        assertIdentity();
        requireMatchingOwner(scope, uid, owner?.value, localStorage.getItem(LEGACY_UID));
        if (!owner) await db.kv.add({ key: OWNER, value: scope });
        assertIdentity();
      });
    } catch (error) {
      if (error instanceof CloudSyncError) throw error;
      throw new CloudSyncError('configuration', 'Could not verify who owns the local data on this device. Cloud sync has been paused.');
    }
    assertIdentity();
    const context = { client: current.client, uid, scope };
    current.authorizedAccess = signal;
    verifiedContexts.set(context, signal);
    return context;
  } catch (error) {
    if (error instanceof CloudSyncError) throw error;
    throw new CloudSyncError('session', SESSION_ERROR);
  }
}

export async function getBrowserServiceCredential(): Promise<{
  userId: string; projectUrl: string; anonKey: string; accessToken: string;
}> {
  const context = await getCloudSyncContext();
  const current = connection;
  if (!context || !current) throw new CloudSyncError('session', 'Sign in to cloud sync before opening the browser.');
  assertCloudSyncContextCurrent(context);
  const { data: { session }, error } = await context.client.auth.getSession();
  assertCloudSyncContextCurrent(context);
  if (error || !session || session.user.id !== context.uid) {
    throw new CloudSyncError('session', 'Your cloud session could not be verified. Sign in again.');
  }
  return {
    userId: context.uid,
    projectUrl: current.config.url,
    anonKey: current.config.key,
    accessToken: session.access_token,
  };
}

/** Check an operation is still authorized before issuing a request or applying its result. */
export function assertCloudSyncContextCurrent(context: CloudSyncContext): void {
  const current = connection;
  const signal = verifiedContexts.get(context);
  if (!current || current.client !== context.client || current.uid !== context.uid || !signal || signal.aborted) {
    throw new CloudSyncError('stale', STALE_ERROR);
  }
  assertConnectionCurrent(current);
}

function authError(error: unknown, fallback: string): string {
  if (error instanceof CloudSyncError) return error.message;
  const info = error as { code?: string; name?: string; status?: number } | null | undefined;
  switch (info?.code) {
    case 'invalid_credentials': return 'That email or password is incorrect.';
    case 'email_not_confirmed': return 'Confirm your email using the link in your inbox, then sign in.';
    case 'user_already_exists': case 'email_exists': return 'An account already uses this email. Sign in instead.';
    case 'signup_disabled': return 'New accounts are disabled for this project. Sign in with an existing account.';
    case 'weak_password': return 'Choose a stronger password and try again.';
    case 'email_address_invalid': case 'validation_failed': return 'Check the email address and try again.';
  }
  if (info?.status === 429) return 'Too many attempts. Wait a moment, then try again.';
  if (info?.status === 401 || info?.status === 403) return 'Check the Project URL and public key in More → Cloud sync.';
  if (info?.name === 'AuthRetryableFetchError' || (info?.status ?? 0) >= 500) {
    return 'Cloud sign-in is unavailable right now. Check your connection and try again.';
  }
  return fallback;
}

export async function signInWithEmail(email: string, password: string): Promise<string | null> {
  const fallback = 'Could not sign in. Check your email, password, and cloud setup, then try again.';
  try {
    const current = getConnection();
    if (!current) return 'Cloud sync is not configured yet.';
    const { error } = await current.client.auth.signInWithPassword({ email: email.trim(), password });
    assertConnectionCurrent(current);
    return error ? authError(error, fallback) : null;
  } catch (error) { return authError(error, fallback); }
}

/** Returns null on immediate success, 'confirm' when email confirmation is required, or a safe error message. */
export async function signUpWithEmail(email: string, password: string): Promise<string | null> {
  const fallback = 'Could not create an account. Check your cloud setup and try again.';
  try {
    const current = getConnection();
    if (!current) return 'Cloud sync is not configured yet.';
    const { data, error } = await current.client.auth.signUp({ email: email.trim(), password });
    assertConnectionCurrent(current);
    if (error) return authError(error, fallback);
    return data.session ? null : 'confirm';
  } catch (error) { return authError(error, fallback); }
}


/** Subscribe to the one-time Supabase password-recovery callback. */
export function onPasswordRecovery(listener: PasswordRecoveryListener): () => void {
  passwordRecoveryListeners.add(listener);
  if (passwordRecoveryActive) listener();
  return () => { passwordRecoveryListeners.delete(listener); };
}

/** Send a reset link; the response is deliberately identical for existing and unknown addresses. */
export async function requestPasswordReset(email: string): Promise<string | null> {
  const fallback = 'Could not request a password reset. Check your connection and try again.';
  try {
    const current = getConnection();
    if (!current) return 'Cloud sync is not configured yet.';
    const redirectTo = new URL('/login?recovery=1', window.location.origin).toString();
    const { error } = await current.client.auth.resetPasswordForEmail(email.trim(), { redirectTo });
    assertConnectionCurrent(current);
    return error ? authError(error, fallback) : null;
  } catch (error) { return authError(error, fallback); }
}

/** Update the password after Supabase returns a verified recovery session. */
export async function updatePassword(password: string): Promise<string | null> {
  const fallback = 'Could not update your password. Request a new reset link and try again.';
  try {
    const current = getConnection();
    if (!current) return 'Cloud sync is not configured yet.';
    const { data: { session }, error: sessionError } = await current.client.auth.getSession();
    assertConnectionCurrent(current);
    if (sessionError || !session || !passwordRecoveryActive) return 'This recovery link is invalid or has expired. Request a new one.';
    const { error } = await current.client.auth.updateUser({ password });
    assertConnectionCurrent(current);
    if (!error) passwordRecoveryActive = false;
    return error ? authError(error, fallback) : null;
  } catch (error) { return authError(error, fallback); }
}

export async function signOutNow(): Promise<string | null> {
  const fallback = 'Could not sign out. Check your connection and try again.';
  try {
    const current = getConnection();
    if (!current) return null;
    const { error } = await current.client.auth.signOut({ scope: 'local' });
    assertConnectionCurrent(current);
    return error ? authError(error, fallback) : null;
  } catch (error) { return authError(error, fallback); }
}

/** Deliver session changes outside the Supabase auth callback; never start sync from inside its lock. */
export function onAuthChange(listener: AuthListener): () => void {
  let current: Connection | null;
  try { current = getConnection(); } catch { current = null; }
  if (!current) {
    let subscribed = true;
    setTimeout(() => { if (subscribed) listener(null, null); }, 0);
    return () => { subscribed = false; };
  }
  current.listeners.add(listener);
  if (current.uid !== undefined) dispatchAuth(current, listener, current.email, current.uid);
  return () => { current.listeners.delete(listener); };
}
