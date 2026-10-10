import type { ApiErrorResponse } from '@bhoomojini/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { describeError, type Logger } from '../logger';
import { HttpError } from './httpError';

export const notFoundHandler: RequestHandler = (_req, res) => {
  const body: ApiErrorResponse = { error: { code: 'NOT_FOUND', message: 'Route not found' } };
  res.status(404).json(body);
};

/** Turns every failure into the same JSON shape and never leaks internal details. */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    let status = 500;
    let body: ApiErrorResponse = {
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
    };

    if (err instanceof HttpError) {
      status = err.status;
      body = { error: { code: err.code, message: err.message, ...(err.details && { details: err.details }) } };
      if (err.headers) res.set(err.headers);
    } else if (err?.type === 'entity.parse.failed') {
      status = 400;
      body = { error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON' } };
    } else if (err?.type === 'entity.too.large') {
      status = 413;
      body = { error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' } };
    }

    if (status >= 500 && !(err instanceof HttpError)) {
      logger.error('request failed', { method: req.method, route: req.route?.path, error: describeError(err) });
    }
    res.status(status).json(body);
  };
}
