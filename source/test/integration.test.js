import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../src/app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CANDIDATE_MOCK_PATHS = [
  path.resolve(__dirname, '../../MOCK_SERVICES/server.js'),
  path.resolve(__dirname, '../../../INPUT_FILES/MOCK_SERVICES/server.js'),
];
const MOCK_SERVER_PATH =
  CANDIDATE_MOCK_PATHS.find((p) => fs.existsSync(p)) || CANDIDATE_MOCK_PATHS[0];
const TEST_TOKEN = 'test-local-receiver-token-987654';

async function waitForHealth(url, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function listenServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('End-to-end integration against supplied MOCK_SERVICES/server.js (TC01-TC12)', async (t) => {
  const mockPort = 14317;
  const mockBase = `http://127.0.0.1:${mockPort}`;
  const mockProc = spawn(process.execPath, [MOCK_SERVER_PATH], {
    env: { ...process.env, MOCK_PORT: String(mockPort), RECEIVER_TOKEN: TEST_TOKEN },
    stdio: 'ignore',
  });

  t.after(() => {
    mockProc.kill('SIGTERM');
  });

  await waitForHealth(`${mockBase}/health`);

  const { server } = createAppServer({
    APP_PORT: '0',
    SLACK_WEBHOOK_URL: `${mockBase}/receiver/slack`,
    RECEIVER_TOKEN: TEST_TOKEN,
    WEBHOOK_TIMEOUT_MS: '1200',
    WEBHOOK_MAX_RETRIES: '2',
    WEBHOOK_RETRY_BASE_MS: '50',
    LOG_LEVEL: 'silent',
  });

  const appBase = await listenServer(server);
  t.after(async () => closeServer(server));

  // TC01: SUCCESS event -> 202 and 1 message in inbox
  await t.test('TC01: SUCCESS event forwards valid Block Kit body once', async () => {
    const res = await fetch(`${appBase}/events/transaction-success`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_id: 'evt_001',
        transaction_id: 'TXN-2026-1001',
        status: 'SUCCESS',
        amount: 1499,
        currency: 'INR',
        customer_ref: 'CUST-311',
        occurred_at: '2026-11-27T01:15:00Z',
      }),
    });
    assert.equal(res.status, 202);
    const body = await res.json();
    assert.equal(body.status, 'forwarded');
    assert.equal(body.receiver_sequence, 1);

    const inboxRes = await fetch(`${mockBase}/receiver/inbox`);
    const inbox = await inboxRes.json();
    assert.equal(inbox.count, 1);
    assert.equal(inbox.messages[0].payload.text, 'Transaction completed: TXN-2026-1001');
  });

  // TC02: Non-JSON body -> 400
  await t.test('TC02: Non-JSON body rejected with 400 and no forward', async () => {
    const res = await fetch(`${appBase}/events/transaction-success`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(res.status, 400);
  });

  // TC03: String amount -> 422
  await t.test('TC03: String amount rejected with 422 and no forward', async () => {
    const res = await fetch(`${appBase}/events/transaction-success`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_id: 'evt_bad',
        transaction_id: 'TXN-2026-9999',
        status: 'SUCCESS',
        amount: 'not-a-number',
        currency: 'INR',
        occurred_at: '2026-11-27T01:15:00Z',
      }),
    });
    assert.equal(res.status, 422);
  });

  // TC04: Missing transaction_id -> 422
  await t.test('TC04: Missing transaction_id rejected with 422 and no forward', async () => {
    const res = await fetch(`${appBase}/events/transaction-success`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_id: 'evt_missing_txn',
        status: 'SUCCESS',
        amount: 500,
        currency: 'INR',
        occurred_at: '2026-11-27T01:15:00Z',
      }),
    });
    assert.equal(res.status, 422);
  });

  // TC05: FAILED transaction -> 200 ignored, no forward
  await t.test('TC05: FAILED transaction ignored with no forward', async () => {
    const res = await fetch(`${appBase}/events/transaction-success`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_id: 'evt_003',
        transaction_id: 'TXN-2026-1003',
        status: 'FAILED',
        amount: 700,
        currency: 'INR',
        occurred_at: '2026-11-27T03:15:00Z',
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ignored');
  });

  // TC06: PENDING transaction -> 200 ignored, no forward
  await t.test('TC06: PENDING transaction ignored with no forward', async () => {
    const res = await fetch(`${appBase}/events/transaction-success`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_id: 'evt_006',
        transaction_id: 'TXN-2026-1006',
        status: 'PENDING',
        amount: 450,
        currency: 'INR',
        occurred_at: '2026-11-27T06:15:00Z',
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ignored');
  });

  // TC09: Repeated event_id -> only one forwarded message
  await t.test('TC09: Repeated event_id deduplicated', async () => {
    const res = await fetch(`${appBase}/events/transaction-success`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_id: 'evt_001',
        transaction_id: 'TXN-2026-1001',
        status: 'SUCCESS',
        amount: 1499,
        currency: 'INR',
        occurred_at: '2026-11-27T01:15:00Z',
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'duplicate');

    const inboxRes = await fetch(`${mockBase}/receiver/inbox`);
    const inbox = await inboxRes.json();
    assert.equal(inbox.count, 1);
  });

  // TC10: Special characters in identifier -> Slack formatting safe
  await t.test('TC10: Special characters in identifier escaped safely', async () => {
    const res = await fetch(`${appBase}/events/transaction-success`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_id: 'evt_special_010',
        transaction_id: 'TXN-<!channel>&<@U999>',
        status: 'SUCCESS',
        amount: 500,
        currency: 'INR',
        occurred_at: '2026-11-27T07:00:00Z',
      }),
    });
    assert.equal(res.status, 202);
    const inboxRes = await fetch(`${mockBase}/receiver/inbox`);
    const inbox = await inboxRes.json();
    const last = inbox.messages.at(-1);
    assert.equal(
      last.payload.text,
      'Transaction completed: TXN-&lt;!channel&gt;&amp;&lt;@U999&gt;'
    );
  });

  // TC11: Valid success with USD -> Correct currency formatting
  await t.test('TC11: Valid success with USD formats USD currency', async () => {
    const res = await fetch(`${appBase}/events/transaction-success`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event_id: 'evt_usd_011',
        transaction_id: 'TXN-2026-USD1',
        status: 'SUCCESS',
        amount: 2499.5,
        currency: 'USD',
        occurred_at: '2026-11-27T08:00:00Z',
      }),
    });
    assert.equal(res.status, 202);
    const inboxRes = await fetch(`${mockBase}/receiver/inbox`);
    const inbox = await inboxRes.json();
    const last = inbox.messages.at(-1);
    assert.ok(JSON.stringify(last.payload).includes('USD 2,499.50'));
  });

  // TC07: Sink authentication missing
  await t.test('TC07: Missing RECEIVER_TOKEN returns 503 actionable error', async () => {
    const { server: noTokenServer } = createAppServer({
      APP_PORT: '0',
      SLACK_WEBHOOK_URL: `${mockBase}/receiver/slack`,
      RECEIVER_TOKEN: '',
      LOG_LEVEL: 'silent',
    });
    const base = await listenServer(noTokenServer);
    try {
      const res = await fetch(`${base}/events/transaction-success`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          event_id: 'evt_no_token',
          transaction_id: 'TXN-NO-TOK',
          status: 'SUCCESS',
          amount: 100,
          currency: 'INR',
          occurred_at: '2026-11-27T01:15:00Z',
        }),
      });
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.equal(body.code, 'MISSING_RECEIVER_TOKEN');
    } finally {
      await closeServer(noTokenServer);
    }
  });

  // Auth failure 401 from receiver
  await t.test('Receiver 401 authentication failure returns 502 without retry', async () => {
    const { server: badTokenServer } = createAppServer({
      APP_PORT: '0',
      SLACK_WEBHOOK_URL: `${mockBase}/receiver/slack`,
      RECEIVER_TOKEN: 'wrong-token',
      LOG_LEVEL: 'silent',
    });
    const base = await listenServer(badTokenServer);
    try {
      const res = await fetch(`${base}/events/transaction-success`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          event_id: 'evt_bad_token',
          transaction_id: 'TXN-BAD-TOK',
          status: 'SUCCESS',
          amount: 100,
          currency: 'INR',
          occurred_at: '2026-11-27T01:15:00Z',
        }),
      });
      assert.equal(res.status, 502);
      const body = await res.json();
      assert.equal(body.code, 'RECEIVER_AUTH_FAILED');
      assert.equal(body.upstream_status, 401);
    } finally {
      await closeServer(badTokenServer);
    }
  });

  // TC08: Receiver slow (> timeout)
  await t.test('TC08: Slow receiver times out within configured timeout', async () => {
    const { server: slowServer } = createAppServer({
      APP_PORT: '0',
      SLACK_WEBHOOK_URL: `${mockBase}/receiver/slow`,
      RECEIVER_TOKEN: TEST_TOKEN,
      WEBHOOK_TIMEOUT_MS: '500',
      LOG_LEVEL: 'silent',
    });
    const base = await listenServer(slowServer);
    try {
      const started = Date.now();
      const res = await fetch(`${base}/events/transaction-success`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          event_id: 'evt_002',
          transaction_id: 'TXN-2026-1002',
          status: 'SUCCESS',
          amount: 2599,
          currency: 'INR',
          occurred_at: '2026-11-27T02:15:00Z',
        }),
      });
      const elapsed = Date.now() - started;
      assert.equal(res.status, 504);
      const body = await res.json();
      assert.equal(body.code, 'RECEIVER_TIMEOUT');
      assert.ok(elapsed < 1500, `Expected fast timeout, took ${elapsed}ms`);
    } finally {
      await closeServer(slowServer);
    }
  });

  // TC12: Webhook unavailable connection refused
  await t.test('TC12: Receiver unavailable returns 503 without crash', async () => {
    const { server: unavailServer } = createAppServer({
      APP_PORT: '0',
      SLACK_WEBHOOK_URL: 'http://127.0.0.1:19999/receiver/slack',
      RECEIVER_TOKEN: TEST_TOKEN,
      WEBHOOK_TIMEOUT_MS: '500',
      WEBHOOK_MAX_RETRIES: '1',
      WEBHOOK_RETRY_BASE_MS: '20',
      LOG_LEVEL: 'silent',
    });
    const base = await listenServer(unavailServer);
    try {
      const res = await fetch(`${base}/events/transaction-success`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          event_id: 'evt_unavail',
          transaction_id: 'TXN-UNAVAIL',
          status: 'SUCCESS',
          amount: 100,
          currency: 'INR',
          occurred_at: '2026-11-27T01:15:00Z',
        }),
      });
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.equal(body.code, 'RECEIVER_UNAVAILABLE');
    } finally {
      await closeServer(unavailServer);
    }
  });
});

test('Transient HTTP 429 and 5xx retries succeed on recovery', async (t) => {
  let attempts = 0;
  const flakyReceiver = http.createServer((req, res) => {
    attempts += 1;
    res.setHeader('content-type', 'application/json');
    if (attempts === 1) {
      res.writeHead(429);
      res.end(JSON.stringify({ error: 'Rate limited' }));
      return;
    }
    if (attempts === 2) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: 'Temporary outage' }));
      return;
    }
    res.writeHead(202);
    res.end(JSON.stringify({ accepted: true, sequence: 1 }));
  });

  const flakyUrl = await listenServer(flakyReceiver);
  t.after(async () => closeServer(flakyReceiver));

  const { server } = createAppServer({
    APP_PORT: '0',
    SLACK_WEBHOOK_URL: flakyUrl,
    RECEIVER_TOKEN: TEST_TOKEN,
    WEBHOOK_TIMEOUT_MS: '1000',
    WEBHOOK_MAX_RETRIES: '2',
    WEBHOOK_RETRY_BASE_MS: '20',
    LOG_LEVEL: 'silent',
  });
  const appBase = await listenServer(server);
  t.after(async () => closeServer(server));

  const res = await fetch(`${appBase}/events/transaction-success`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      event_id: 'evt_retry_ok',
      transaction_id: 'TXN-RETRY-1',
      status: 'SUCCESS',
      amount: 100,
      currency: 'INR',
      occurred_at: '2026-11-27T01:15:00Z',
    }),
  });
  assert.equal(res.status, 202);
  assert.equal(attempts, 3);
});
