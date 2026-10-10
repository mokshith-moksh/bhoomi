import { waitUntil } from '@vercel/functions';
import { createApp } from './app';
import { systemClock } from './clock';
import { loadConfig } from './config';
import { buildServices } from './container';
import { createLogger, describeError } from './logger';
import { createStore } from './redis';

/**
 * Entry point when the backend runs as a Vercel Function (see api/index.js and vercel.json).
 *
 * Vercel has no long-lived server process: a function instance is only kept running while it
 * is answering a request. A search continues after its `202` has been sent, so two things are
 * different from server.ts:
 *  - `waitUntil` tells Vercel the search is still in progress, keeping the instance alive;
 *  - every search gets a hard time limit a little below the function's `maxDuration`, so it
 *    is recorded as SEARCH_INCOMPLETE instead of being cut off without a trace.
 */
const VERCEL_SEARCH_LIMIT_MS = 270_000; // vercel.json sets maxDuration to 300 s

const logger = createLogger(process.env.LOG_LEVEL === 'debug' ? 'debug' : 'info');

function build() {
  try {
    const loaded = loadConfig();
    const config = { ...loaded, maxSearchDurationMs: loaded.maxSearchDurationMs || VERCEL_SEARCH_LIMIT_MS };
    const store = createStore(config, logger);
    const { service } = buildServices({
      config,
      store,
      clock: systemClock,
      fetchImpl: (url, init) => fetch(url, init),
      logger,
      keepAlive: (work) => waitUntil(work),
    });
    logger.info('backend function initialised', { region: process.env.VERCEL_REGION, store: config.upstash ? 'upstash' : 'memory' });
    return createApp({ frontendOrigins: config.frontendOrigins, service, store, logger });
  } catch (err) {
    logger.error('startup failed', { error: describeError(err) });
    throw err;
  }
}

export default build();
