const sensitiveWords = /\b(?:buy|purchase|pay|checkout|order|send|submit|delete|remove|publish|post|transfer|withdraw|confirm|save|upload|unsubscribe|sign out|log ?out|password|passcode|secret|token|username|user name|e-?mail|verification code|one-time|otp|credit card|card number|ssn|account number|phone|mobile)\b/i;
const blockedHost = /^(?:localhost|.*\.(?:localhost|local|internal)|metadata\.google\.internal)$/i;

function isPrivateIpv4(host) {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 0 || parts[0] === 10 || parts[0] === 127
    || (parts[0] === 169 && parts[1] === 254)
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127)
    || (parts[0] === 192 && (parts[1] === 0 || parts[1] === 168))
    || (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19 || parts[1] === 51))
    || (parts[0] === 203 && parts[1] === 0 && parts[2] === 113)
    || parts[0] >= 224;
}

export function browserUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a complete web address.'); }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const isIpv6 = host.includes(':');
  const mappedIpv4 = host.startsWith('::ffff:') ? host.slice(7) : '';
  if (!['http:', 'https:'].includes(url.protocol) || !host || url.username || url.password
    || blockedHost.test(host) || isPrivateIpv4(host) || isPrivateIpv4(mappedIpv4) || host === '::1'
    || (isIpv6 && (host === '::' || host === '::1' || host.startsWith('::ffff:') || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('ff') || /^fe[89ab]/.test(host)))) {
    throw new Error('That address is not allowed in the hosted browser. Use a public HTTP or HTTPS website.');
  }
  return url.href;
}

export function requiresHumanControl(target) {
  const label = [target?.label, target?.text, target?.ariaLabel, target?.name].filter(Boolean).join(' ');
  if (target?.type === 'password' || target?.type === 'file') return true;
  if (target?.tag === 'button' && target?.formId) return true;
  if (target?.type === 'submit') return true;
  return sensitiveWords.test(label);
}

// Recovery from an unexpected dialog, pop-up, or editor. Only these labels may close a dialog without
// the person. Cancel and Back are left out on purpose: Cancel can discard edits and Back changes the page.
const dismissLabel = /^(?:close|done|dismiss|not now|no thanks|got it|skip)(?: (?:dialog|modal|window|popup|pop-up|editor|panel|preview))?$/;
// Wording that means closing could lose work. The person decides these.
const unsavedWording = /unsaved|not (?:been )?saved|discard|lose (?:your |any |all )?(?:changes|edits|work)|save (?:your )?changes|changes (?:have not|haven't) been saved/i;
// A dialog that asks the person to confirm something permanent or consequential. Its button may be the confirm.
const confirmWording = /are you sure|cannot be undone|can(?:not|'t) be undone|permanently|this will (?:publish|delete|remove|send|submit|save|charge|pay|cancel)/i;

export function isDismissLabel(label) {
  return dismissLabel.test(String(label ?? '').trim().replace(/\s+/g, ' ').replace(/[.!]+$/, '').toLowerCase());
}

/**
 * Decide whether one control inside the open dialog may be pressed to close that dialog.
 * It judges the control, not only its label: a submit button, a link, or a sensitive label is refused
 * even when it says Done or Close. Returns { dismiss: true } or { dismiss: false, reason }.
 */
export function dismissalDecision(target, dialogText = '') {
  if (!target?.inDialog) return { dismiss: false, reason: 'That control is not inside the open dialog.' };
  if (target.tag !== 'button' && target.role !== 'button') return { dismiss: false, reason: 'Only a button can close a dialog automatically.' };
  if (target.disabled) return { dismiss: false, reason: 'That button is disabled.' };
  if (target.href) return { dismiss: false, reason: 'That control is a link, which could leave the page.' };
  if (target.submits) return { dismiss: false, reason: 'That button submits its form, so it could save or send the dialog. The person decides.' };
  if (!isDismissLabel(target.label)) return { dismiss: false, reason: 'That button does not only close the dialog.' };
  if (sensitiveWords.test(target.label)) return { dismiss: false, reason: 'That button is a consequential action.' };
  if (unsavedWording.test(dialogText)) return { dismiss: false, reason: 'The dialog mentions unsaved changes. Closing could lose them, so the person decides.' };
  if (confirmWording.test(dialogText)) return { dismiss: false, reason: 'The dialog asks you to confirm something that cannot be undone. The person decides.' };
  return { dismiss: true };
}

const DISMISS_ORDER = ['close', 'done', 'dismiss', 'not now', 'no thanks', 'got it', 'skip'];
/** Which dismiss label to use when a dialog offers more than one. Lower is preferred; all of them only close. */
export function dismissRank(label) {
  const text = String(label ?? '').trim().replace(/\s+/g, ' ').replace(/[.!]+$/, '').toLowerCase();
  const index = DISMISS_ORDER.findIndex((word) => text === word || text.startsWith(`${word} `));
  return index < 0 ? DISMISS_ORDER.length : index;
}
