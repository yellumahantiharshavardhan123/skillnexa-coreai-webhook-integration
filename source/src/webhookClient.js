/**
 * Outbound Slack-compatible webhook client with authentication, timeout protection,
 * and bounded exponential-backoff retries for transient failures.
 */

export class WebhookDeliveryError extends Error {
  constructor(message, { statusCode = 502, code = 'WEBHOOK_ERROR', upstreamStatus = null } = {}) {
    super(message);
    this.name = 'WebhookDeliveryError';
    this.statusCode = statusCode;
    this.code = code;
    this.upstreamStatus = upstreamStatus;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status) {
  return status === 429 || (status >= 500 && status <= 599);
}

export async function forwardToSlack({
  url,
  token,
  payload,
  timeoutMs,
  maxRetries,
  retryBaseMs,
  logger,
  eventId,
  transactionId,
}) {
  if (!token) {
    throw new WebhookDeliveryError(
      'Receiver authentication token (RECEIVER_TOKEN) is not configured',
      { statusCode: 503, code: 'MISSING_RECEIVER_TOKEN' }
    );
  }

  let lastError = null;
  const totalAttempts = maxRetries + 1;

  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-receiver-token': token,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      clearTimeout(timer);

      const responseText = await response.text();
      let responseBody = null;
      try {
        responseBody = responseText ? JSON.parse(responseText) : null;
      } catch {
        responseBody = { raw: responseText.slice(0, 200) };
      }

      if (response.ok) {
        return {
          status: response.status,
          body: responseBody,
          attempts: attempt,
        };
      }

      // Permanent auth / client errors: do NOT retry.
      if (response.status === 401 || response.status === 403) {
        throw new WebhookDeliveryError(
          `Receiver authentication failed with HTTP ${response.status}`,
          {
            statusCode: 502,
            code: 'RECEIVER_AUTH_FAILED',
            upstreamStatus: response.status,
          }
        );
      }

      if (!isRetryableStatus(response.status)) {
        throw new WebhookDeliveryError(
          `Receiver rejected payload with HTTP ${response.status}`,
          {
            statusCode: 502,
            code: 'RECEIVER_REJECTED',
            upstreamStatus: response.status,
          }
        );
      }

      // Retryable 429 / 5xx
      lastError = new WebhookDeliveryError(
        `Receiver returned transient HTTP ${response.status}`,
        {
          statusCode: response.status === 429 ? 429 : 502,
          code: response.status === 429 ? 'RECEIVER_RATE_LIMITED' : 'RECEIVER_UPSTREAM_ERROR',
          upstreamStatus: response.status,
        }
      );

      if (attempt < totalAttempts) {
        const delayMs = retryBaseMs * 2 ** (attempt - 1);
        logger?.warn('webhook_retry_scheduled', {
          event_id: eventId,
          transaction_id: transactionId,
          attempt,
          upstream_status: response.status,
          delay_ms: delayMs,
        });
        await sleep(delayMs);
        continue;
      }
      throw lastError;
    } catch (err) {
      clearTimeout(timer);

      if (err instanceof WebhookDeliveryError) {
        throw err;
      }

      // Timeout: fail promptly within configured timeout budget without hanging.
      if (err?.name === 'AbortError') {
        throw new WebhookDeliveryError(
          `Receiver request timed out after ${timeoutMs}ms`,
          { statusCode: 504, code: 'RECEIVER_TIMEOUT' }
        );
      }

      // Network / connection failure (e.g., ECONNREFUSED): bounded retry.
      lastError = new WebhookDeliveryError(
        `Receiver unreachable: ${err?.cause?.code || err?.message || 'connection error'}`,
        { statusCode: 503, code: 'RECEIVER_UNAVAILABLE' }
      );

      if (attempt < totalAttempts) {
        const delayMs = retryBaseMs * 2 ** (attempt - 1);
        logger?.warn('webhook_network_retry', {
          event_id: eventId,
          transaction_id: transactionId,
          attempt,
          error_code: err?.cause?.code || err?.name || 'NETWORK_ERROR',
          delay_ms: delayMs,
        });
        await sleep(delayMs);
        continue;
      }
      throw lastError;
    }
  }

  throw lastError;
}
