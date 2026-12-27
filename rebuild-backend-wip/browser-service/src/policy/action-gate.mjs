// Server-side approval gate for browser actions. Client flags such as `approved: true` are ignored.
import { ApiError } from '../http/errors.mjs';
import { classifyTarget } from './classify.mjs';
import { fingerprintTarget } from './approval-tokens.mjs';

/**
 * Decides whether an action may proceed.
 * Returns { proceed: true } or { proceed: false, result } where result is a contract-shaped
 * BrowserActionResult (needsApproval / needsHuman with reason, plus approvalToken when issued).
 * Throws ACTION_BLOCKED for refused targets.
 */
export function evaluateGate({ store, identity, sessionId, action, target, approvalToken }) {
  const decision = classifyTarget(target);
  if (decision.level === 'allow') return { proceed: true };
  if (decision.level === 'blocked') throw new ApiError('ACTION_BLOCKED', decision.reason);
  if (decision.level === 'human') {
    return { proceed: false, result: { needsHuman: true, reason: decision.reason } };
  }
  // approval: the token must match this exact target, or a fresh one is issued.
  const fingerprint = fingerprintTarget(action, target);
  const ok = store.consume({ token: approvalToken, userId: identity.userId, sessionId, action, fingerprint });
  if (ok) return { proceed: true, approved: true };
  const issued = store.issue({ userId: identity.userId, sessionId, action, fingerprint });
  return {
    proceed: false,
    result: {
      needsApproval: true,
      approvalLabel: decision.approvalLabel,
      reason: approvalToken
        ? 'The control changed or the approval expired. Review it and approve again.'
        : decision.reason,
      approvalToken: issued.token,
    },
  };
}

/**
 * click_at without a recognized target must never become a blind click.
 * It returns a manual-control result instead of clicking.
 */
export function gateClickAt({ target }) {
  if (!target) {
    return {
      proceed: false,
      result: {
        needsHuman: true,
        reason: 'There is no recognized control at that spot. Complete it yourself in the live browser, then ask Thiã to continue.',
      },
    };
  }
  return null; // fall through to evaluateGate with the known target
}
