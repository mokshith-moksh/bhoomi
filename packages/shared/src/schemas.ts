import { z } from 'zod';

export const DEFAULT_FILTERS = {
  districtCode: '23',
  districtName: 'Hassan / ಹಾಸನ',
  talukCode: '6',
  talukName: 'Arkalgud / ಅರಕಲಗೂಡು',
  fromDate: '2026-02-02',
  toDate: '2026-07-08',
} as const;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** True only for real calendar dates written as YYYY-MM-DD. */
export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const isoDate = (label: string) =>
  z
    .string({ error: `${label} is required` })
    .trim()
    .refine(isValidIsoDate, { error: `${label} must be a valid date in YYYY-MM-DD format` });

const code = (label: string) =>
  z
    .string({ error: `${label} must be a string of digits` })
    .trim()
    .regex(/^\d{1,3}$/, { error: `${label} must be 1 to 3 digits` })
    .refine((v) => Number(v) > 0, { error: `${label} must be greater than zero` })
    // "06" and "6" are the same code; normalise so they share cache keys.
    .transform((v) => String(Number(v)));

/**
 * Application numbers are identifiers, not quantities: they are accepted and kept as strings only.
 * A JSON number is rejected rather than coerced.
 */
export const applicationNumberSchema = z
  .string({ error: 'Application number must be sent as a string' })
  .trim()
  .min(1, { error: 'Application number is required' })
  .regex(/^[A-Za-z0-9]{5,30}$/, {
    error: 'Application number must be 5 to 30 letters or digits, with no spaces',
  });

export const createSearchSchema = z
  .strictObject({
    applicationNumber: applicationNumberSchema,
    districtCode: code('District code'),
    talukCode: code('Taluk code'),
    fromDate: isoDate('From date'),
    toDate: isoDate('To date'),
  })
  .superRefine((value, ctx) => {
    if (value.fromDate > value.toDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['toDate'],
        message: 'To date must be on or after the from date',
      });
    }
  });

export type CreateSearchInput = z.infer<typeof createSearchSchema>;

export const searchIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, {
    error: 'Invalid search id',
  });
