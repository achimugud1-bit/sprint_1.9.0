// Server-issued, short-lived, single-use approval tokens.
// A token is bound to user, session, action and a target fingerprint. Only its SHA-256 hash is stored.
import { createHash, randomBytes } from 'node:crypto';

export const APPROVAL_TTL_MS = 120_000;
const MAX_TOKENS = 5_000;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

/** Stable fingerprint of the target the user actually saw. Changes to the control invalidate the token. */
export function fingerprintTarget(action, target) {
  const canonical = JSON.stringify({
    action,
    tag: target?.tag ?? null,
    type: target?.type ?? null,
    label: String(target?.label ?? '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 120),
    href: target?.href ?? null,
    index: target?.index ?? null,
    url: target?.url ?? null,
    x: target?.x ?? null,
    y: target?.y ?? null,
    button: target?.button ?? null,
    option: target?.option ?? null,
    valueHash: target?.valueHash ?? null,
  });
  return sha256(canonical);
}

export function createApprovalStore({ ttlMs = APPROVAL_TTL_MS, clock = Date.now, random = () => randomBytes(32).toString('base64url') } = {}) {
  const records = new Map(); // hash(token) -> record

  function purge() {
    const now = clock();
    for (const [key, rec] of records) {
      if (rec.used || rec.expiresAt <= now) records.delete(key);
    }
    // Bound memory: drop the oldest entries beyond the cap.
    while (records.size > MAX_TOKENS) records.delete(records.keys().next().value);
  }

  return {
    /** Issues a token for exactly this binding. Returns { token, expiresAt }. */
    issue({ userId, sessionId, action, fingerprint }) {
      purge();
      const token = random();
      const expiresAt = clock() + ttlMs;
      records.set(sha256(token), { userId, sessionId, action, fingerprint, expiresAt, used: false });
      return { token, expiresAt };
    },

    /** Consumes a token only if every binding matches and it has not expired or been used. */
    consume({ token, userId, sessionId, action, fingerprint }) {
      if (typeof token !== 'string' || !token || token.length > 128) return false;
      const key = sha256(token);
      const rec = records.get(key);
      if (!rec) return false;
      // Single use: remove on first attempt, even when a binding is wrong, so a token cannot be probed.
      records.delete(key);
      if (rec.used || rec.expiresAt <= clock()) return false;
      return rec.userId === userId && rec.sessionId === sessionId && rec.action === action && rec.fingerprint === fingerprint;
    },

    get size() {
      return records.size;
    },
  };
}
