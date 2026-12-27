// Structured, redacted logging. Never log tokens, keys, page text or request bodies.

const SENSITIVE_KEY = /token|secret|key|authorization|password|cookie|text|body|base64|content/i;

export function redact(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    if (SENSITIVE_KEY.test(k)) {
      out[k] = '[redacted]';
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = redact(v);
    } else {
      out[k] = v;
    }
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
