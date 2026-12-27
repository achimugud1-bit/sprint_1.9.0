// Classifies a browser action target. The server decides, never the client.
//   allow          - proceed
//   approval       - consequential control: needs a fresh single-use approval token
//   human          - the person must act in the live browser (passwords, files, unknown targets)
//   blocked        - refused outright (for example disabled controls)
// Keyword matching is a heuristic. Its misses are the reason unknown targets are never treated as safe.

const SENSITIVE_WORDS = /\b(?:buy|purchase|pay|checkout|order|send|submit|delete|remove|publish|post|transfer|withdraw|confirm|save|upload|unsubscribe|sign out|log ?out|password|passcode|secret|token|username|user name|e-?mail|verification code|one-time|otp|credit card|card number|ssn|account number|phone|mobile)\b/i;

export function labelOf(target) {
  return [target?.label, target?.text, target?.ariaLabel, target?.name].filter(Boolean).join(' ');
}

export function isSensitiveTarget(target) {
  if (target?.type === 'password' || target?.type === 'file') return true;
  if (target?.tag === 'button' && target?.formId) return true;
  if (target?.type === 'submit') return true;
  return SENSITIVE_WORDS.test(labelOf(target));
}

/** target: { tag, type, label, href, formId, disabled } from the page, or null when unknown. */
export function classifyTarget(target) {
  if (!target) return { level: 'human', reason: 'That spot is not a recognized control. Complete it yourself in the live browser, then ask Thiã to continue.' };
  if (target.type === 'password' || target.type === 'file') {
    return { level: 'human', reason: 'This field may contain sensitive information. Enter it yourself in the live browser.' };
  }
  if (target.disabled) {
    return { level: 'blocked', reason: 'That control is disabled right now. Inspect the page again.' };
  }
  if (isSensitiveTarget(target)) {
    return {
      level: 'approval',
      approvalLabel: (target.label || target.text || 'this control').slice(0, 120),
      reason: 'Thiã wants to use a control that may make a consequential change.',
    };
  }
  return { level: 'allow' };
}
