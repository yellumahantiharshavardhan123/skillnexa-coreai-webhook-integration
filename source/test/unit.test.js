import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  HttpError,
  assertJsonContentType,
  parseJsonBody,
  validateTransactionEvent,
} from '../src/validator.js';
import {
  buildSlackPayload,
  escapeSlackMrkdwn,
  formatAmount,
  formatUtcTimestamp,
} from '../src/slackFormatter.js';
import { IdempotencyStore } from '../src/idempotency.js';
import { sanitizeForLog } from '../src/logger.js';

test('validator accepts valid SUCCESS event and strips extra PII fields', () => {
  const event = validateTransactionEvent({
    event_id: 'evt_001',
    transaction_id: 'TXN-2026-1001',
    status: 'SUCCESS',
    amount: 1499,
    currency: 'INR',
    customer_ref: 'CUST-311',
    occurred_at: '2026-11-27T01:15:00Z',
  });
  assert.equal(event.event_id, 'evt_001');
  assert.equal('customer_ref' in event, false);
});

test('validator rejects non-JSON content-type and malformed JSON with 400', () => {
  assert.throws(() => assertJsonContentType({ 'content-type': 'text/plain' }), (err) => {
    return err instanceof HttpError && err.statusCode === 400;
  });
  assert.throws(() => parseJsonBody('{bad-json'), (err) => {
    return err instanceof HttpError && err.statusCode === 400;
  });
  assert.throws(() => parseJsonBody('[]'), (err) => {
    return err instanceof HttpError && err.statusCode === 400;
  });
});

test('validator rejects missing fields, string amount, and invalid status with 422', () => {
  assert.throws(
    () =>
      validateTransactionEvent({
        event_id: 'evt_bad',
        status: 'SUCCESS',
        amount: 100,
        currency: 'INR',
        occurred_at: '2026-11-27T01:15:00Z',
      }),
    (err) => err instanceof HttpError && err.statusCode === 422
  );

  assert.throws(
    () =>
      validateTransactionEvent({
        event_id: 'evt_bad',
        transaction_id: 'TXN-1',
        status: 'SUCCESS',
        amount: '100',
        currency: 'INR',
        occurred_at: '2026-11-27T01:15:00Z',
      }),
    (err) => err instanceof HttpError && err.statusCode === 422
  );

  assert.throws(
    () =>
      validateTransactionEvent({
        event_id: 'evt_bad',
        transaction_id: 'TXN-1',
        status: 'UNKNOWN',
        amount: 100,
        currency: 'INR',
        occurred_at: '2026-11-27T01:15:00Z',
      }),
    (err) => err instanceof HttpError && err.statusCode === 422
  );
});

test('slackFormatter escapes mrkdwn special characters and excludes PII', () => {
  assert.equal(escapeSlackMrkdwn('TXN-<@U123>&<!channel>\nline2'), 'TXN-&lt;@U123&gt;&amp;&lt;!channel&gt; line2');
  assert.equal(formatAmount(1499, 'INR'), 'INR 1,499.00');
  assert.equal(formatAmount(250.5, 'USD'), 'USD 250.50');
  assert.equal(formatUtcTimestamp('2026-11-27T01:15:00Z'), '2026-11-27 01:15:00 UTC');

  const payload = buildSlackPayload({
    event_id: 'evt_010',
    transaction_id: 'TXN-<script>&test',
    status: 'SUCCESS',
    amount: 1499,
    currency: 'USD',
    occurred_at: '2026-11-27T01:15:00Z',
  });

  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes('CUST-'), false);
  assert.equal(payload.text, 'Transaction completed: TXN-&lt;script&gt;&amp;test');
  assert.equal(payload.blocks[0].type, 'header');
  assert.equal(payload.blocks[1].type, 'section');
  assert.ok(serialized.includes('USD 1,499.00'));
  assert.ok(serialized.includes('2026-11-27 01:15:00 UTC'));
});

test('idempotency store coalesces concurrent calls and persists to disk', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'idem-test-'));
  const storePath = path.join(tmpDir, 'idempotency.json');
  const store = new IdempotencyStore(storePath);

  let executions = 0;
  const work = async () => {
    executions += 1;
    await new Promise((r) => setTimeout(r, 30));
    return { receiver_sequence: 1 };
  };

  const [r1, r2] = await Promise.all([
    store.runOnce('evt_concurrent', work),
    store.runOnce('evt_concurrent', work),
  ]);

  assert.equal(executions, 1);
  assert.equal(r1.duplicate, false);
  assert.equal(r2.duplicate, true);

  // Reload from disk and verify persistence
  const reloaded = new IdempotencyStore(storePath);
  assert.ok(reloaded.getProcessed('evt_concurrent'));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('logger redacts sensitive keys and PII', () => {
  const sanitized = sanitizeForLog({
    event_id: 'evt_001',
    token: 'super-secret-token',
    customer_ref: 'CUST-311',
    nested: { 'x-receiver-token': 'abc' },
  });
  assert.equal(sanitized.token, '[REDACTED]');
  assert.equal(sanitized.customer_ref, '[REDACTED]');
  assert.equal(sanitized.nested['x-receiver-token'], '[REDACTED]');
  assert.equal(sanitized.event_id, 'evt_001');
});
