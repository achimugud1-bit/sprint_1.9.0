// Structured, redacted logging. Never log tokens, keys, page text or request bodies.

// Matches secret-bearing names anywhere in the key, and exact names that carry page or request content.
const SENSITIVE_KEY = /(token|secret|password|passwd|cookie|authorization|apikey|api_key|anonkey|privatekey|base64)|^(text|body|content|html|key)$/i;

function redactValue(value, depth) {
  if (depth > 8) return '[truncated]';
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
  if (value && typeof value === 'object') return redact(value, depth + 1);
  return value;
}

export function redact(fields = {}, depth = 0) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = SENSITIVE_KEY.test(k) ? '[redacted]' : redactValue(v, depth);
  }
  return out;
}

export function createLogger(sink = (line) => process.stdout.write(line + '\n')) {
  return {
    log(level, event, fields = {}) {
      sink(JSON.stringify({ time: new Date().toISOString(), level, event, ...redact(fields) }));
    },
    info(event, fields) { this.log('info', event, fields); },
    warn(event, fields) { this.log('warn', event, fields); },
    error(event, fields) { this.log('error', event, fields); },
  };
}
