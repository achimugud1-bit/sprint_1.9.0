export class CloudSyncError extends Error {
  readonly code: 'configuration' | 'session' | 'mismatch' | 'stale';

  constructor(code: CloudSyncError['code'], message: string) {
    super(message);
    this.name = 'CloudSyncError';
    this.code = code;
  }
}

export interface CloudConfig { url: string; key: string }

function isPublicKey(key: string): boolean {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return true;
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)) return false;
  try {
    const [header, payload] = key.split('.');
    const decode = (part: string) => JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
    // This is a client-side key type check, not signature or session verification.
    return decode(header)?.alg === 'HS256' && decode(payload)?.role === 'anon';
  } catch {
    return false;
  }
}

export function validateCloudConfig(rawUrl: string, rawKey: string): CloudConfig {
  const input = rawUrl.trim();
  let url: URL | undefined;
  if (/^https:\/\/[^/?#\\\s@%]+\/?$/i.test(input)) {
    try { url = new URL(input); } catch { /* Show the same safe validation error. */ }
  }
  if (!url || url.protocol !== 'https:' || !url.hostname) {
    throw new CloudSyncError('configuration', 'Enter the HTTPS Supabase Project URL without a path or query.');
  }
  const key = rawKey.trim();
  if (!isPublicKey(key)) {
    throw new CloudSyncError('configuration', 'Use the public publishable or legacy anon key. Secret and service_role keys are not allowed.');
  }
  return { url: url.origin, key };
}

export function scopeFor(url: string, uid: string): string {
  return JSON.stringify([url, uid]);
}

export function requireMatchingOwner(scope: string, uid: string, persisted: unknown, legacy: string | null): void {
  if ((persisted !== undefined && persisted !== scope) || (legacy !== null && legacy !== uid)) {
    throw new CloudSyncError('mismatch', 'This device’s local data belongs to a different cloud project or account. Return to the original project and sign in with the account already used on this device. No local data was changed.');
  }
}
