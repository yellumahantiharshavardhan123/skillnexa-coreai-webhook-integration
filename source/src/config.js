/**
 * Application configuration loader.
 * Reads all runtime and security settings from environment variables.
 */

export function loadConfig(overrides = {}) {
  const env = { ...process.env, ...overrides };

  const appPort = parsePositiveInt(env.APP_PORT, 4318);
  const webhookTimeoutMs = parsePositiveInt(env.WEBHOOK_TIMEOUT_MS, 1200);
  const webhookMaxRetries = parseNonNegativeInt(env.WEBHOOK_MAX_RETRIES, 2);
  const webhookRetryBaseMs = parsePositiveInt(env.WEBHOOK_RETRY_BASE_MS, 100);
  const maxBodyBytes = parsePositiveInt(env.MAX_BODY_BYTES, 65_536);

  return {
    appHost: env.APP_HOST || '127.0.0.1',
    appPort,
    transactionApiUrl: env.TRANSACTION_API_URL || 'http://127.0.0.1:4317',
    slackWebhookUrl: env.SLACK_WEBHOOK_URL || 'http://127.0.0.1:4317/receiver/slack',
    receiverToken: typeof env.RECEIVER_TOKEN === 'string' ? env.RECEIVER_TOKEN.trim() : '',
    webhookTimeoutMs,
    webhookMaxRetries,
    webhookRetryBaseMs,
    maxBodyBytes,
    idempotencyStorePath: typeof env.IDEMPOTENCY_STORE_PATH === 'string' ? env.IDEMPOTENCY_STORE_PATH.trim() : '',
    logLevel: (env.LOG_LEVEL || 'info').toLowerCase(),
  };
}

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : fallback;
}

function parseNonNegativeInt(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  return Number.isInteger(num) && num >= 0 ? num : fallback;
}
