import http from 'node:http';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import {
  HttpError,
  assertJsonContentType,
  parseJsonBody,
  validateTransactionEvent,
} from './validator.js';
import { buildSlackPayload } from './slackFormatter.js';
import { IdempotencyStore } from './idempotency.js';
import { forwardToSlack, WebhookDeliveryError } from './webhookClient.js';

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        reject(new HttpError(413, 'Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', (err) => reject(err));
  });
}

export function createAppServer(configOverrides = {}) {
  const config = loadConfig(configOverrides);
  const logger = createLogger(config.logLevel);
  const idempotency = new IdempotencyStore(config.idempotencyStorePath);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${config.appHost}:${config.appPort}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, {
        ok: true,
        service: 'core-ai-services-webhook-integration',
      });
    }

    if (req.method === 'POST' && url.pathname === '/events/transaction-success') {
      try {
        assertJsonContentType(req.headers);
        const rawBody = await readRequestBody(req, config.maxBodyBytes);
        const rawPayload = parseJsonBody(rawBody);
        const event = validateTransactionEvent(rawPayload);

        if (event.status !== 'SUCCESS') {
          logger.info('transaction_event_ignored', {
            event_id: event.event_id,
            transaction_id: event.transaction_id,
            status: event.status,
          });
          return sendJson(res, 200, {
            status: 'ignored',
            reason: `Transaction status ${event.status} does not trigger notification`,
            event_id: event.event_id,
            transaction_id: event.transaction_id,
          });
        }

        const { duplicate, record } = await idempotency.runOnce(event.event_id, async () => {
          const slackPayload = buildSlackPayload(event);
          const ack = await forwardToSlack({
            url: config.slackWebhookUrl,
            token: config.receiverToken,
            payload: slackPayload,
            timeoutMs: config.webhookTimeoutMs,
            maxRetries: config.webhookMaxRetries,
            retryBaseMs: config.webhookRetryBaseMs,
            logger,
            eventId: event.event_id,
            transactionId: event.transaction_id,
          });

          logger.info('transaction_notification_forwarded', {
            event_id: event.event_id,
            transaction_id: event.transaction_id,
            amount: event.amount,
            currency: event.currency,
            receiver_status: ack.status,
            receiver_sequence: ack.body?.sequence ?? null,
            attempts: ack.attempts,
          });

          return {
            transaction_id: event.transaction_id,
            receiver_status: ack.status,
            receiver_sequence: ack.body?.sequence ?? null,
          };
        });

        if (duplicate) {
          logger.info('transaction_event_duplicate', {
            event_id: event.event_id,
            transaction_id: event.transaction_id,
          });
          return sendJson(res, 200, {
            status: 'duplicate',
            message: 'Event already processed; notification not re-sent',
            event_id: event.event_id,
            transaction_id: event.transaction_id,
            receiver_sequence: record?.receiver_sequence ?? null,
          });
        }

        return sendJson(res, 202, {
          status: 'forwarded',
          event_id: event.event_id,
          transaction_id: event.transaction_id,
          receiver_sequence: record.receiver_sequence,
        });
      } catch (err) {
        if (err instanceof HttpError) {
          logger.warn('transaction_event_rejected', {
            status_code: err.statusCode,
            error: err.message,
          });
          return sendJson(res, err.statusCode, {
            error: err.message,
            ...(err.details ? { details: err.details } : {}),
          });
        }

        if (err instanceof WebhookDeliveryError) {
          logger.error('webhook_delivery_failed', {
            status_code: err.statusCode,
            code: err.code,
            upstream_status: err.upstreamStatus,
            error: err.message,
          });
          return sendJson(res, err.statusCode, {
            error: err.message,
            code: err.code,
            ...(err.upstreamStatus ? { upstream_status: err.upstreamStatus } : {}),
          });
        }

        logger.error('unexpected_internal_error', {
          error: err?.message || 'Unknown error',
        });
        return sendJson(res, 500, { error: 'Internal server error' });
      }
    }

    return sendJson(res, 404, { error: 'Not found' });
  });

  return { server, config, logger };
}
