import cors from 'cors';
import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { HttpError } from './httpError';

/** CORS for the configured frontend origin(s) only. */
export function corsMiddleware(allowedOrigins: string[]): RequestHandler {
  return cors({
    origin: (origin, callback) => callback(null, !origin || allowedOrigins.includes(origin)),
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
    exposedHeaders: ['Retry-After'],
    maxAge: 600,
  });
}

/**
 * Browsers always send Origin on cross-site requests, so a request carrying an Origin that is
 * not ours is refused outright rather than merely left without CORS headers.
 */
export function rejectForeignOrigins(allowedOrigins: string[]): RequestHandler {
  return (req, _res, next) => {
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.includes(origin)) {
      next(new HttpError(403, 'ORIGIN_NOT_ALLOWED', 'This origin is not allowed to use the API'));
      return;
    }
    next();
  };
}

/**
 * Per-IP limiter. Counters are kept in memory per instance, which is enough for basic abuse
 * protection; the limit that protects the government service is the Redis-backed dispatcher.
 */
export function ipRateLimit(limitPerMinute: number): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: limitPerMinute,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, _res, next) =>
      next(new HttpError(429, 'TOO_MANY_REQUESTS', 'Too many requests. Please wait a minute and try again.')),
  });
}
