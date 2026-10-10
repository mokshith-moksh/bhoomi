import { createSearchSchema, searchIdSchema } from '@bhoomojini/shared';
import { Router, type RequestHandler } from 'express';
import { HttpError } from '../middleware/httpError';
import type { SearchService } from '../services/searchService';
import { parseOrThrow } from '../validators/request';

const searchNotFound = () =>
  new HttpError(404, 'SEARCH_NOT_FOUND', 'No search exists with this id. It may have expired.');

export function searchRoutes(
  service: SearchService,
  limits: { create: RequestHandler; read: RequestHandler },
): Router {
  const router = Router();

  router.post('/', limits.create, async (req, res) => {
    const input = parseOrThrow(createSearchSchema, req.body ?? {}, 'Please correct the highlighted fields');
    const { httpStatus, body } = await service.create(input);
    res.status(httpStatus).json(body);
  });

  router.get('/:id', limits.read, async (req, res) => {
    const id = parseOrThrow(searchIdSchema, req.params.id, 'Invalid search id');
    const status = await service.get(id);
    if (!status) throw searchNotFound();
    res.set('Cache-Control', 'no-store').json(status);
  });

  router.post('/:id/cancel', limits.read, async (req, res) => {
    const id = parseOrThrow(searchIdSchema, req.params.id, 'Invalid search id');
    const status = await service.cancel(id);
    if (!status) throw searchNotFound();
    res.status(status.status === 'QUEUED' || status.status === 'RUNNING' ? 202 : 200).json(status);
  });

  return router;
}
