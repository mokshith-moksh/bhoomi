import 'dotenv/config';
import { createApp } from './app';
import { systemClock } from './clock';
import { loadConfig } from './config';
import { buildServices } from './container';
import { createLogger, describeError } from './logger';
import { createStore } from './redis';

const logger = createLogger(process.env.LOG_LEVEL === 'debug' ? 'debug' : 'info');

function main() {
  const config = loadConfig();
  const store = createStore(config, logger);
  const { service } = buildServices({
    config,
    store,
    clock: systemClock,
    fetchImpl: (url, init) => fetch(url, init),
    logger,
  });
  const app = createApp({ frontendOrigins: config.frontendOrigins, service, store, logger });

  const server = app.listen(config.port, () => {
    logger.info('backend listening', { port: config.port, env: config.nodeEnv, store: config.upstash ? 'upstash' : 'memory' });
  });

  // Render sends SIGTERM on every deploy and restart. Running searches cannot be handed to
  // another process, so they are recorded as SEARCH_INCOMPLETE before the process exits.
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info('shutting down', { signal });
    const force = setTimeout(() => process.exit(1), 20_000);
    force.unref();
    server.close();
    service
      .shutdown()
      .catch((err) => logger.error('shutdown error', { error: describeError(err) }))
      .finally(() => process.exit(0));
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

try {
  main();
} catch (err) {
  logger.error('startup failed', { error: describeError(err) });
  process.exit(1);
}
