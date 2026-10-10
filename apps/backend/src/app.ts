import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Logger } from './logger';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { corsMiddleware, ipRateLimit, rejectForeignOrigins } from './middleware/security';
import type { KeyValueStore } from './redis/store';
import { healthRoutes } from './routes/health';
import { searchRoutes } from './routes/searches';
import type { SearchService } from './services/searchService';

export interface AppDeps {
  frontendOrigins: string[];
  service: SearchService;
  store: KeyValueStore;
  logger: Logger;
  /** Per-IP requests per minute. */
  rateLimits?: { create: number; read: number };
}

export function createApp(deps: AppDeps): Express {
  const { frontendOrigins, service, store, logger } = deps;
  const rateLimits = deps.rateLimits ?? { create: 10, read: 240 };
  const app = express();

  // Render and similar hosts terminate TLS at one proxy hop; needed for correct client IPs.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  // This is a JSON API read by a page on another origin, so cross-origin reads must be allowed;
  // which origins may actually read is decided by the CORS allow-list below.
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(corsMiddleware(frontendOrigins));
  app.use(rejectForeignOrigins(frontendOrigins));
  app.use(express.json({ limit: '10kb' }));

  app.use('/api', healthRoutes(store, logger));
  app.use(
    '/api/searches',
    searchRoutes(service, {
      create: ipRateLimit(rateLimits.create),
      read: ipRateLimit(rateLimits.read),
    }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
