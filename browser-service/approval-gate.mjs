// Server-side approval gate for consequential browser actions.
// Client flags (approved, expectLabel) are ignored. Only a server-issued token that matches the
// exact target, action and value, and has not been used or expired, lets an action proceed.
import { fingerprintTarget } from './approval-tokens.mjs';
import { requiresHumanControl } from './policy.mjs';

const SECRET_TYPES = ['password', 'file'];
const APPROVAL_REASON = 'Thiã wants to use a control that may make a consequential change.';
const CHANGED_REASON = 'The control changed or the approval expired. Review it and approve again.';
const TOO_MANY_REASON = 'Too many approvals are waiting for this browser session. Do this step yourself in the live browser.';

/**
 * Returns null when the action may proceed, or a contract-shaped result:
 *   { needsHuman, reason }                     - the person must act in the live browser
 *   { needsApproval, approvalLabel, reason, approvalToken } - a fresh token for this exact target
 *
 * Password and file fields are human-only for every action, point clicks included. The gate never
 * issues a token for them, so no approval can ever reach one.
 */
export function gateAction({
  store, userId, sessionId, action, target, text = '', approvalToken,
}) {
  if (SECRET_TYPES.includes(target?.type)) {
    return { needsHuman: true, reason: 'This field may contain sensitive information. Enter it yourself in the live browser.' };
  }
  const sensitive = requiresHumanControl(target) || (Boolean(text) && requiresHumanControl({ label: text }));
  if (!sensitive) return null;

  const fingerprint = fingerprintTarget(action, target);
  if (store.consume({ token: approvalToken, userId, sessionId, action, fingerprint })) return null;

  const issued = store.issue({ userId, sessionId, action, fingerprint });
  if (!issued) return { needsHuman: true, reason: TOO_MANY_REASON };
  return {
    needsApproval: true,
    approvalLabel: (target?.label || target?.text || text || 'this control').slice(0, 120),
    reason: approvalToken ? CHANGED_REASON : APPROVAL_REASON,
    approvalToken: issued.token,
  };
}
