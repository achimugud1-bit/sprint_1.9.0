// Server-issued, short-lived, single-use approval tokens for consequential browser actions.
// A token is bound to user, session, action and a fingerprint of the exact target the person saw
// (control identity, DOM path including shadow hosts, typed value or chosen option).
// Only SHA-256 hashes of tokens are stored. Tokens never go to the model.
//
// Storage is process-local. The browser service runs as one instance because its live sessions
// are also process-local (see README). A token from another instance simply does not match.
import { createHash, randomBytes } from 'node:crypto';

export const APPROVAL_TTL_MS = 120_000;
export const MAX_PENDING_PER_USER = 50;
export const MAX_PENDING_TOTAL = 20_000;
const MAX_TOKEN_CHARS = 128;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

/** Hash of a typed or selected value, so the approval binds the exact text without storing it. */
export const hashValue = (value) => sha256(String(value ?? ''));

/** Stable fingerprint of the target the person saw. Any change to it invalidates the token. */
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
    optionValue: target?.optionValue ?? null,
    optionSignature: target?.optionSignature ?? null,
    role: target?.role ?? null,
    formId: target?.formId ?? null,
    valueHash: target?.valueHash ?? null,
    pathHash: target?.pathHash ?? null,
  });
  return sha256(canonical);
}

/**
 * Pending approvals. Issuing refuses (returns null) past the per-user or total cap instead of
 * evicting someone else's pending approval.
 */
export function createApprovalStore({
  ttlMs = APPROVAL_TTL_MS,
  clock = Date.now,
  random = () => randomBytes(32).toString('base64url'),
  maxPerUser = MAX_PENDING_PER_USER,
  maxTotal = MAX_PENDING_TOTAL,
} = {}) {
  const records = new Map(); // sha256(token) -> { userId, sessionId, action, fingerprint, expiresAt }
  const pendingByUser = new Map();

  function forget(key, rec) {
    records.delete(key);
    const left = (pendingByUser.get(rec.userId) ?? 1) - 1;
    if (left > 0) pendingByUser.set(rec.userId, left); else pendingByUser.delete(rec.userId);
  }

  function purge() {
    const now = clock();
    for (const [key, rec] of records) if (rec.expiresAt <= now) forget(key, rec);
  }

  return {
    /** Issues a token for exactly this binding, or returns null when the caps are reached. */
    issue({ userId, sessionId, action, fingerprint }) {
      purge();
      if (records.size >= maxTotal || (pendingByUser.get(userId) ?? 0) >= maxPerUser) return null;
      const token = random();
      const expiresAt = clock() + ttlMs;
      records.set(sha256(token), { userId, sessionId, action, fingerprint, expiresAt });
      pendingByUser.set(userId, (pendingByUser.get(userId) ?? 0) + 1);
      return { token, expiresAt };
    },

    /**
     * Consumes a token only if every binding matches and it has not expired.
     * The record is removed on the first attempt, even when a binding is wrong, so a token
     * cannot be probed and cannot be used twice. Synchronous, so concurrent calls cannot both win.
     */
    consume({ token, userId, sessionId, action, fingerprint }) {
      if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_CHARS) return false;
      const key = sha256(token);
      const rec = records.get(key);
      if (!rec) return false;
      forget(key, rec);
      if (rec.expiresAt <= clock()) return false;
      return rec.userId === userId && rec.sessionId === sessionId
        && rec.action === action && rec.fingerprint === fingerprint;
    },

    /** Drops every pending token for a session that has ended. */
    revokeSession(sessionId) {
      for (const [key, rec] of records) if (rec.sessionId === sessionId) forget(key, rec);
    },

    get size() {
      return records.size;
    },
  };
}
