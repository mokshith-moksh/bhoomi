import { z } from 'zod';

/** Thrown when the government service answers 2xx with a body we cannot trust. */
export class InvalidUpstreamResponse extends Error {
  override name = 'InvalidUpstreamResponse';
}

export interface SurveyorList {
  /** Surveyor names exactly as the service returned them, de-duplicated, in service order. */
  names: string[];
  /** Rows for the requested taluk that carried no usable surveyor name. */
  skipped: number;
}

export interface ApplicationRecord {
  applNo: string;
  surName: string | null;
  applType: string | null;
  allotedDate: string | null;
  dateOfSurvey: string | null;
  districtName: string | null;
  talukName: string | null;
}

export interface RecordList {
  records: ApplicationRecord[];
  /** Rows that carried no usable application number and so could not be compared. */
  skipped: number;
}

export const surveyorListSchema: z.ZodType<SurveyorList> = z.object({
  names: z.array(z.string().min(1)),
  skipped: z.number().int().min(0),
});

const nullableString = z.string().nullable();
export const recordListSchema: z.ZodType<RecordList> = z.object({
  records: z.array(
    z.object({
      applNo: z.string().min(1),
      surName: nullableString,
      applType: nullableString,
      allotedDate: nullableString,
      dateOfSurvey: nullableString,
      districtName: nullableString,
      talukName: nullableString,
    }),
  ),
  skipped: z.number().int().min(0),
});

/**
 * Both government endpoints currently answer with a JSON *string* that itself contains the
 * JSON array (double encoding). Plain arrays are accepted too in case that is ever fixed.
 */
export function parseRowArray(body: string): Record<string, unknown>[] {
  if (body.trim() === '') throw new InvalidUpstreamResponse('empty response body');
  let value: unknown;
  try {
    value = JSON.parse(body);
    if (typeof value === 'string') value = JSON.parse(value);
  } catch {
    throw new InvalidUpstreamResponse('response body is not valid JSON');
  }
  if (!Array.isArray(value)) throw new InvalidUpstreamResponse('response is not a JSON array');
  for (const row of value) {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) {
      throw new InvalidUpstreamResponse('response array contains a non-object row');
    }
  }
  return value as Record<string, unknown>[];
}

const text = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

/**
 * The surveyor endpoint returns rows for every taluk in the district, each tagged with
 * `TalukCode`, so rows for other taluks are dropped here. A row with no TalukCode at all is
 * kept: searching one surveyor too many is safe, silently skipping one is not.
 */
export function extractSurveyors(rows: Record<string, unknown>[], talukCode: string): SurveyorList {
  const wanted = Number(talukCode);
  const names = new Set<string>();
  let skipped = 0;
  for (const row of rows) {
    const rowTaluk = row.TalukCode;
    if (rowTaluk !== undefined && rowTaluk !== null && rowTaluk !== '') {
      const numeric = Number(rowTaluk);
      if (Number.isFinite(numeric) && numeric !== wanted) continue;
    }
    const name = row.Sur_name;
    if (typeof name !== 'string' || name.trim() === '') {
      skipped += 1;
      continue;
    }
    names.add(name);
  }
  if (names.size === 0 && skipped > 0) {
    throw new InvalidUpstreamResponse('surveyor rows contain no usable Sur_name values');
  }
  return { names: [...names], skipped };
}

export function extractRecords(rows: Record<string, unknown>[]): RecordList {
  const records: ApplicationRecord[] = [];
  let skipped = 0;
  for (const row of rows) {
    const raw = row.Appl_no;
    let applNo: string | null = null;
    if (typeof raw === 'string') {
      applNo = text(raw);
    } else if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) {
      // Only reached if the service ever sends a bare number; a safe integer round-trips exactly.
      applNo = String(raw);
    }
    if (applNo === null) {
      skipped += 1;
      continue;
    }
    records.push({
      applNo,
      surName: text(row.Sur_name),
      applType: text(row.Appl_type),
      allotedDate: text(row.Alloted_date),
      dateOfSurvey: text(row.DateofSurvey),
      districtName: text(row.DistrictName),
      talukName: text(row.TalukName),
    });
  }
  return { records, skipped };
}
