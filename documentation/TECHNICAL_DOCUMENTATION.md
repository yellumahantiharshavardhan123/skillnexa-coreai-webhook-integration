# Technical Documentation — Transaction-to-Slack Webhook Integration

**Client:** Core AI Services India  
**Platform:** SkillNexa Hub  
**Job ID:** `HmJjK0oqJYAOYTRK17qg`  
**Assignment Reference:** `jc80m8TLSnPoSHWSEdcY4N3EGr53_HmJjK0oqJYAOYTRK17qg`  
**Date:** 28 November 2026  

---

## 1. Project Overview

This project implements a production-grade Node.js webhook integration service that listens for transaction events on `POST /events/transaction-success`, validates incoming JSON payloads against the Core AI Services contract, filters for `SUCCESS` transactions, enforces idempotency per `event_id`, transforms valid events into Slack Block Kit JSON (with mrkdwn escaping and zero PII), and forwards notifications to a Slack-compatible webhook receiver with environment-based authentication, timeout protection, and bounded retries.

## 2. System Architecture

```
+---------------------------+        POST /events/transaction-success        +-----------------------------------+
|  Transaction Event Source | ---------------------------------------------> |  Integration Service (Port 4318)  |
|  (or Postman / Test Suite)|                                                |  - validator.js (JSON & Schema)   |
+---------------------------+                                                |  - idempotency.js (Coalescing)    |
                                                                             |  - slackFormatter.js (Block Kit)  |
                                                                             |  - webhookClient.js (Auth/Retry)  |
                                                                             +-----------------+-----------------+
                                                                                               |
                                                                             POST /receiver/slack
                                                                             Header: x-receiver-token
                                                                                               |
                                                                                               v
+---------------------------+        GET /receiver/inbox                     +-----------------------------------+
|  Verification / Audit     | <--------------------------------------------- |  Mock Receiver & Txn API (4317)   |
+---------------------------+                                                +-----------------------------------+
```

## 3. Technology Stack

- **Runtime:** Node.js `>=20` (verified on `v24.6.0`)
- **Module System:** ES Modules (`"type": "module"`)
- **Dependencies:** Zero external npm dependencies; uses built-in `node:http`, `node:fs`, `node:path`, `node:test`, `node:assert/strict`, and native `fetch` / `AbortController`.

## 4. Installation Requirements

- Node.js `>=20` and `npm`
- No `npm install` step required (zero third-party runtime dependencies).

## 5. Environment Configuration

All configuration is read from environment variables (`INPUT_FILES/STARTER/.env.example`):

| Variable | Default | Description |
|---|---|---|
| `APP_HOST` | `127.0.0.1` | Bind host for integration server |
| `APP_PORT` | `4318` | Listening port for integration server |
| `MOCK_PORT` | `4317` | Listening port for supplied fixture server |
| `TRANSACTION_API_URL` | `http://127.0.0.1:4317` | Fixture transaction API base URL |
| `SLACK_WEBHOOK_URL` | `http://127.0.0.1:4317/receiver/slack` | Outbound Slack-compatible receiver URL |
| `RECEIVER_TOKEN` | *(required, empty in example)* | Shared secret sent in `x-receiver-token` |
| `WEBHOOK_TIMEOUT_MS` | `1200` | Outbound request timeout (ms) |
| `WEBHOOK_MAX_RETRIES` | `2` | Maximum retries on transient `429`/`5xx`/network errors |
| `WEBHOOK_RETRY_BASE_MS` | `100` | Base backoff delay (ms) |
| `IDEMPOTENCY_STORE_PATH` | *(optional)* | Optional JSON file path for persistent idempotency |
| `LOG_LEVEL` | `info` | Structured log threshold (`debug`, `info`, `warn`, `error`, `silent`) |

## 6. Transaction API Endpoint (Supplied Fixture Service)

Running on `http://127.0.0.1:4317`:
- `GET /health` — Returns `{ "ok": true, "service": "fixture" }`
- `GET /transactions` — Returns `{ "events": [...] }` (8 fixture events from `transaction_events.json`)
- `GET /transactions/:transaction_id` — Returns single transaction or `404`
- `POST /receiver/slack` — Validates `x-receiver-token` and Slack Block Kit `{ text, blocks }`, appends to inbox, returns `202`
- `GET /receiver/inbox` — Returns `{ "count": N, "messages": [...] }`
- `POST /receiver/slow` — Sleeps 3,500 ms and returns `504` (timeout simulation)

## 7. Webhook Endpoint

Running on `http://127.0.0.1:4318`:
- `GET /health` — Returns `200 { "ok": true, "service": "core-ai-services-webhook-integration" }`
- `POST /events/transaction-success` — Accepts `application/json` transaction events and returns:
  - `202 Accepted` — `SUCCESS` event formatted and delivered to receiver
  - `200 OK` — Non-`SUCCESS` event (`FAILED` / `PENDING`) ignored, or duplicate `event_id` deduplicated
  - `400 Bad Request` — Non-JSON content-type, empty body, malformed JSON, or non-object JSON
  - `413 Payload Too Large` — Body exceeds `MAX_BODY_BYTES` (default 65,536 bytes)
  - `422 Unprocessable Entity` — Missing required fields or invalid field types/values
  - `502 Bad Gateway` — Receiver rejected request (`401`/`403`/`5xx`)
  - `503 Service Unavailable` — Missing `RECEIVER_TOKEN` or receiver unreachable (`ECONNREFUSED`)
  - `504 Gateway Timeout` — Receiver exceeded `WEBHOOK_TIMEOUT_MS`

## 8. JSON Payload Structure

Expected incoming event (`FIXTURES/success_payload.json`):

```json
{
  "event_id": "evt_001",
  "transaction_id": "TXN-2026-1001",
  "status": "SUCCESS",
  "amount": 1499,
  "currency": "INR",
  "customer_ref": "CUST-311",
  "occurred_at": "2026-11-27T01:15:00Z"
}
```

## 9. Validation Rules

Implemented in `src/validator.js`:
- `Content-Type` must include `application/json` (`400` otherwise).
- Body must parse as a non-null, non-array JSON object (`400` otherwise).
- `event_id`: non-empty string (`422`).
- `transaction_id`: non-empty string (`422`).
- `status`: must be `SUCCESS`, `FAILED`, or `PENDING` (`422`). Only `SUCCESS` triggers forwarding.
- `amount`: finite non-negative number (`typeof amount === 'number' && Number.isFinite(amount) && amount >= 0`) (`422`).
- `currency`: 3-letter uppercase ISO code matching `/^[A-Z]{3}$/` (`422`).
- `occurred_at`: valid ISO-8601 timestamp string (`422`).

## 10. Payload Mapping

- `transaction_id` -> Escaped via `escapeSlackMrkdwn` and placed in `text` and `Transaction ID` field.
- `amount` + `currency` -> Formatted with `Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })` (e.g., `INR 1,499.00`, `USD 2,499.50`).
- `status` -> Escaped and placed in `Status` field.
- `occurred_at` -> Normalized to UTC string (`YYYY-MM-DD HH:MM:SS UTC`) in `Timestamp (UTC)` field.
- `customer_ref` -> Explicitly stripped and never forwarded or logged.

## 11. Slack Block Kit Structure

Matches `REFERENCE/slack_blockkit_example.json`:

```json
{
  "text": "Transaction completed: TXN-2026-1001",
  "blocks": [
    {
      "type": "header",
      "text": { "type": "plain_text", "text": "Transaction completed" }
    },
    {
      "type": "section",
      "fields": [
        { "type": "mrkdwn", "text": "*Transaction ID*\nTXN-2026-1001" },
        { "type": "mrkdwn", "text": "*Amount*\nINR 1,499.00" },
        { "type": "mrkdwn", "text": "*Status*\nSUCCESS" },
        { "type": "mrkdwn", "text": "*Timestamp (UTC)*\n2026-11-27 01:15:00 UTC" }
      ]
    }
  ]
}
```

## 12. Authentication and Security

- Outbound requests include `x-receiver-token: <RECEIVER_TOKEN>` read from environment variables.
- If `RECEIVER_TOKEN` is unset, forwarding fails immediately with `503 MISSING_RECEIVER_TOKEN`.
- `src/logger.js` automatically redacts sensitive keys (`token`, `x-receiver-token`, `authorization`, `customer_ref`, `secret`, `password`, etc.).
- `escapeSlackMrkdwn` escapes `&`, `<`, `>` and normalizes control characters to prevent Slack mrkdwn/mention injection.
- `.gitignore` excludes `.env`, `.env.*`, `data/`, and `*.log`.

## 13. Idempotency Implementation

`src/idempotency.js` (`IdempotencyStore`) provides:
- **In-flight coalescing:** Concurrent requests with the same `event_id` await the same promise, ensuring only one outbound POST is sent.
- **Processed cache:** Completed `event_id`s are recorded only after a `2xx` receiver acknowledgment. Subsequent requests return `200 { "status": "duplicate" }`.
- **Optional persistence:** Setting `IDEMPOTENCY_STORE_PATH` enables atomic JSON file persistence (`write` to temp file + `rename`).
- **Limitations:** Default in-memory mode resets on process restart; file-backed mode is single-instance only (multi-instance deployments would require Redis or a shared database).

## 14. Timeout and Retry Handling

Implemented in `src/webhookClient.js`:
- **Timeout:** Each outbound `fetch` uses `AbortController` with `WEBHOOK_TIMEOUT_MS` (default `1200` ms). Timeouts (`AbortError`) fail immediately with `504 RECEIVER_TIMEOUT` without retrying so callers receive a deterministic response within the timeout budget.
- **Retries:** Bounded exponential backoff (`WEBHOOK_MAX_RETRIES=2`, `WEBHOOK_RETRY_BASE_MS=100` ms -> 100 ms, 200 ms) is applied **only** to transient `429`, `5xx`, and network connection errors. Permanent `400`, `401`, `403`, and `422` errors are never retried.

## 15. Error Handling

All errors are caught cleanly in `src/app.js` and mapped to structured JSON responses without exposing stack traces or secrets.

## 16. Testing Methodology

- **Automated Unit & Integration Tests (`npm test`):** 21 tests using `node --test` covering `validator.js`, `slackFormatter.js`, `idempotency.js`, `logger.js`, and full end-to-end HTTP flows against `MOCK_SERVICES/server.js` plus a flaky `429`/`503` recovery server.
- **Live Verification Script:** Executed all 12 cases (`TC01`–`TC12`) from `TEST_CASES.csv` against live processes on ports `4317` and `4318`, capturing `TEST_EXECUTION_LOG.csv` and `receiver_inbox_evidence.json`.
- **Postman Collection:** Updated `Transaction_Webhook_Tests.postman_collection.json` with 7 requests and `pm.test` assertions. (Newman CLI execution is `BLOCKED` locally because `newman` is not installed.)

## 17. Actual Test Execution Results

- **Unit & Integration Suite (`npm test`):** `21` total, `21` passed, `0` failed (863 ms).
- **Live Acceptance Matrix (`TC01`–`TC12`):** `12` total, `12` passed, `0` failed.
- **Receiver Inbox Count:** `3` genuine Slack-compatible messages delivered (`TC01`, `TC10`, `TC11`), confirming zero leakage from invalid, ignored, duplicate, or failed cases.

## 18. Known Limitations

- The supplied `/receiver/slack` endpoint is a local Slack-compatible mock receiver; delivery to `127.0.0.1:4317` does not constitute live Slack workspace delivery.
- `newman` CLI is not installed on this workstation; Postman collection execution via Newman is marked `BLOCKED` (all equivalent scenarios were verified via Node.js live HTTP execution).
- Default idempotency is in-memory unless `IDEMPOTENCY_STORE_PATH` is configured.

## 19. Setup and Execution Instructions

```bash
# Terminal 1 — Start fixture & mock receiver
cd INPUT_FILES/STARTER
export RECEIVER_TOKEN="replace-with-private-local-token"
npm run start:fixtures

# Terminal 2 — Start integration service
cd INPUT_FILES/STARTER
export RECEIVER_TOKEN="replace-with-private-local-token"
npm start

# Run syntax check and automated tests
npm run check
npm test
```
