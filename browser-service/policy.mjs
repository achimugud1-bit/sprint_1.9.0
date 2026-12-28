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
