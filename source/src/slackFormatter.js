/**
 * Slack Block Kit payload builder, mrkdwn escaper, and outbound validator.
 * Excludes all customer PII (e.g., customer_ref) and sensitive secrets.
 */

const AMOUNT_FORMATTER = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function escapeSlackMrkdwn(input) {
  return String(input)
    .replace(/[\r\n\t\x00-\x1F\x7F]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .trim();
}

export function formatAmount(amount, currency) {
  return `${escapeSlackMrkdwn(currency)} ${AMOUNT_FORMATTER.format(amount)}`;
}

export function formatUtcTimestamp(isoString) {
  const date = new Date(isoString);
  return date.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

export function buildSlackPayload(event) {
  const safeTxnId = escapeSlackMrkdwn(event.transaction_id);
  const safeStatus = escapeSlackMrkdwn(event.status);
  const formattedAmount = formatAmount(event.amount, event.currency);
  const formattedTime = formatUtcTimestamp(event.occurred_at);

  const payload = {
    text: `Transaction completed: ${safeTxnId}`,
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: 'Transaction completed',
        },
      },
      {
        type: 'section',
        fields: [
          {
            type: 'mrkdwn',
            text: `*Transaction ID*\n${safeTxnId}`,
          },
          {
            type: 'mrkdwn',
            text: `*Amount*\n${formattedAmount}`,
          },
          {
            type: 'mrkdwn',
            text: `*Status*\n${safeStatus}`,
          },
          {
            type: 'mrkdwn',
            text: `*Timestamp (UTC)*\n${formattedTime}`,
          },
        ],
      },
    ],
  };

  validateSlackPayload(payload);
  return payload;
}

export function validateSlackPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Slack payload must be an object');
  }
  if (typeof payload.text !== 'string' || payload.text.trim().length === 0) {
    throw new Error('Slack payload text must be a non-empty string');
  }
  if (!Array.isArray(payload.blocks) || payload.blocks.length === 0) {
    throw new Error('Slack payload blocks must be a non-empty array');
  }
  for (const block of payload.blocks) {
    if (!block || typeof block.type !== 'string') {
      throw new Error('Each Slack block must have a valid type');
    }
  }
}
