import { createAppServer } from './app.js';

const { server, config, logger } = createAppServer();

server.listen(config.appPort, config.appHost, () => {
  logger.info('integration_server_started', {
    url: `http://${config.appHost}:${config.appPort}`,
    slack_webhook_url: config.slackWebhookUrl,
    timeout_ms: config.webhookTimeoutMs,
    max_retries: config.webhookMaxRetries,
  });
});

function shutdown(signal) {
  logger.info('integration_server_stopping', { signal });
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
