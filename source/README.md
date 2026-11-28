# Core AI Services India — Transaction-to-Slack Webhook Integration

Node.js (>=20) webhook integration that listens for transaction events on `POST /events/transaction-success`, validates payloads against the Core AI Services contract, filters for `SUCCESS` events, prevents duplicate notifications via idempotency, maps transactions to Slack Block Kit JSON (with mrkdwn escaping and zero PII), and forwards them to the configured Slack-compatible receiver with authentication, timeout protection, and bounded retries.

## Requirements

- Node.js `>=20` (uses native `node:http`, `node:test`, and `fetch`; zero external npm dependencies)
- npm

## Setup & Configuration

1. Copy `.env.example` to `.env` (or export environment variables in your shell):
   ```bash
   cp .env.example .env
   ```
2. Set `RECEIVER_TOKEN` to a private, non-empty local token in both the fixture server and integration server environments. Never commit `.env` or any real token.

### Environment Variables

| Variable | Default | Description |
|---|---|---|
| `APP_HOST` | `127.0.0.1` | Bind host for the integration server |
| `APP_PORT` | `4318` | Port for the integration server |
| `MOCK_PORT` | `4317` | Port for the supplied fixture/mock receiver server |
| `TRANSACTION_API_URL` | `http://127.0.0.1:4317` | Base URL for the transaction API |
| `SLACK_WEBHOOK_URL` | `http://127.0.0.1:4317/receiver/slack` | Target Slack-compatible webhook receiver URL |
| `RECEIVER_TOKEN` | *(required)* | Shared secret sent in the `x-receiver-token` header |
| `WEBHOOK_TIMEOUT_MS` | `1200` | Outbound HTTP request timeout in milliseconds |
| `WEBHOOK_MAX_RETRIES` | `2` | Maximum retry attempts for transient `429`/`5xx`/network errors |
| `WEBHOOK_RETRY_BASE_MS` | `100` | Base delay (ms) for exponential backoff |
| `IDEMPOTENCY_STORE_PATH` | *(empty = in-memory)* | Optional JSON file path to persist processed `event_id` records |
| `LOG_LEVEL` | `info` | Structured log level (`debug`, `info`, `warn`, `error`, `silent`) |

## Running Locally

Terminal A (Supplied Fixture & Local Slack-Compatible Receiver):
```bash
export RECEIVER_TOKEN="<your-local-token>"
npm run start:fixtures
```

Terminal B (Integration Service):
```bash
export RECEIVER_TOKEN="<your-local-token>"
npm start
```

## Endpoints

- `GET /health` — Health check (`200 OK`)
- `POST /events/transaction-success` — Receives transaction event JSON:
  - `202 Accepted` — Valid `SUCCESS` event forwarded to receiver
  - `200 OK` — `FAILED`/`PENDING` event ignored, or duplicate `event_id` deduplicated
  - `400 Bad Request` — Non-JSON content-type or malformed JSON
  - `422 Unprocessable Entity` — Missing required fields or invalid types/values
  - `502 Bad Gateway` / `503 Service Unavailable` / `504 Gateway Timeout` — Upstream auth, unavailability, or timeout errors

## Running Tests & Checks

```bash
npm run check
npm test
```
