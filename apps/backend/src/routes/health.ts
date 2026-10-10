import { Router } from 'express';
import { describeError, type Logger } from '../logger';
import type { KeyValueStore } from '../redis/store';

const READY_TIMEOUT_MS = 5000;

export function healthRoutes(store: KeyValueStore, logger: Logger): Router {
  const router = Router();

  /** Liveness: the process is up. Deliberately does not touch Redis. */
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
  });

  /** Readiness: the dependencies a search needs are reachable. */
  router.get('/ready', async (_req, res) => {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        store.ping(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), READY_TIMEOUT_MS);
        }),
      ]);
      res.json({ status: 'ready', checks: { redis: 'ok' } });
    } catch (err) {
      logger.warn('readiness check failed', { error: describeError(err) });
      res.status(503).json({ status: 'not_ready', checks: { redis: 'unavailable' } });
    } finally {
      clearTimeout(timer);
    }
  });

  return router;
}
