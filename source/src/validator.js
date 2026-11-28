/**
 * Payload parser and schema validator for POST /events/transaction-success.
 */

const ALLOWED_STATUSES = new Set(['SUCCESS', 'FAILED', 'PENDING']);
const CURRENCY_REGEX = /^[A-Z]{3}$/;
const ISO_8601_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export class HttpError extends Error {
  constructor(statusCode, message, details = undefined) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function assertJsonContentType(headers) {
  const contentType = headers['content-type'];
  if (!contentType || !contentType.toLowerCase().includes('application/json')) {
    throw new HttpError(400, 'Content-Type must be application/json');
  }
}

export function parseJsonBody(rawBody) {
  if (typeof rawBody !== 'string' || rawBody.trim().length === 0) {
    throw new HttpError(400, 'Request body must be a non-empty JSON object');
  }
  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, 'Malformed JSON payload');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, 'JSON payload must be an object');
  }
  return parsed;
}

export function validateTransactionEvent(payload) {
  const errors = [];

  if (typeof payload.event_id !== 'string' || payload.event_id.trim().length === 0) {
    errors.push({ field: 'event_id', message: 'event_id must be a non-empty string' });
  }

  if (
    typeof payload.transaction_id !== 'string' ||
    payload.transaction_id.trim().length === 0
  ) {
    errors.push({
      field: 'transaction_id',
      message: 'transaction_id must be a non-empty string',
    });
  }

  if (typeof payload.status !== 'string' || !ALLOWED_STATUSES.has(payload.status)) {
    errors.push({
      field: 'status',
      message: 'status must be one of SUCCESS, FAILED, PENDING',
    });
  }

  if (
    typeof payload.amount !== 'number' ||
    !Number.isFinite(payload.amount) ||
    payload.amount < 0
  ) {
    errors.push({
      field: 'amount',
      message: 'amount must be a finite non-negative number',
    });
  }

  if (typeof payload.currency !== 'string' || !CURRENCY_REGEX.test(payload.currency)) {
    errors.push({
      field: 'currency',
      message: 'currency must be a 3-letter uppercase ISO code (e.g., INR, USD)',
    });
  }

  if (
    typeof payload.occurred_at !== 'string' ||
    !ISO_8601_REGEX.test(payload.occurred_at) ||
    !Number.isFinite(Date.parse(payload.occurred_at))
  ) {
    errors.push({
      field: 'occurred_at',
      message: 'occurred_at must be a valid ISO-8601 timestamp string',
    });
  }

  if (errors.length > 0) {
    throw new HttpError(422, 'Payload validation failed', errors);
  }

  return {
    event_id: payload.event_id.trim(),
    transaction_id: payload.transaction_id.trim(),
    status: payload.status,
    amount: payload.amount,
    currency: payload.currency,
    occurred_at: payload.occurred_at,
  };
}
