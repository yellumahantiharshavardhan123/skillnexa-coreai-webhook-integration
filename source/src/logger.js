/**
 * Structured JSON logger with automatic redaction of sensitive fields and PII.
 */

const SENSITIVE_KEYS = new Set([
  'token',
  'receiver_token',
  'receivertoken',
  'x-receiver-token',
  'authorization',
  'secret',
  'password',
  'api_key',
  'apikey',
  'customer_ref',
  'customer_id',
  'email',
  'phone',
]);

const LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

export function sanitizeForLog(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(sanitizeForLog);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeForLog(v);
      }
    }
    return out;
  }
  return value;
}

export function createLogger(level = 'info') {
  const minLevel = LEVELS[level] ?? LEVELS.info;

  function log(lvl, event, meta = {}) {
    if ((LEVELS[lvl] ?? LEVELS.info) < minLevel) return;
    const entry = {
      timestamp: new Date().toISOString(),
      level: lvl,
      event,
      ...sanitizeForLog(meta),
    };
    const line = JSON.stringify(entry);
    if (lvl === 'error') {
      console.error(line);
    } else {
      console.log(line);
    }
  }

  return {
    debug: (event, meta) => log('debug', event, meta),
    info: (event, meta) => log('info', event, meta),
    warn: (event, meta) => log('warn', event, meta),
    error: (event, meta) => log('error', event, meta),
  };
}
