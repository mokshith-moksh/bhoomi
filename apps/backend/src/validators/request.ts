import type { z } from 'zod';
import { HttpError } from '../middleware/httpError';

export function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown, message = 'Invalid request'): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const details = parsed.error.issues.map((issue) => ({
    field: issue.path.join('.') || 'body',
    message: issue.message,
  }));
  throw new HttpError(400, 'VALIDATION_ERROR', message, details);
}
