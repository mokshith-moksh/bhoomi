import type { IncompleteReason, SearchFilters, SearchResult } from '@bhoomojini/shared';
import { SearchAbort, type SearchContext, type UpstreamService } from '../services/upstreamService';

/** Abort reason: the user asked for the search to stop. */
export class SearchCancelled extends Error {
  override name = 'SearchCancelled';
}
/** Abort reason: the server is shutting down. */
export class SearchInterrupted extends Error {
  override name = 'SearchInterrupted';
}

export type SearchOutcome =
  | { status: 'FOUND'; result: SearchResult }
  | { status: 'NOT_FOUND' }
  | { status: 'SEARCH_INCOMPLETE'; reason: IncompleteReason }
  | { status: 'CANCELLED' };

export interface SearchProgress {
  surveyorsChecked: number;
  totalSurveyors: number | null;
  skippedRecords: number;
}

export interface RunSearchParams {
  filters: SearchFilters;
  applicationNumber: string;
  upstream: UpstreamService;
  ctx: SearchContext;
  progress: SearchProgress;
  /** Called after the surveyor list is known and after every surveyor is fully checked. */
  onProgress: () => Promise<void>;
  isCancelRequested: () => Promise<boolean>;
}

/**
 * The search itself: fetch the surveyor list, then check surveyors strictly one at a time.
 *
 * The three possible answers are kept apart by construction:
 *  - FOUND is returned only from the exact string comparison below;
 *  - NOT_FOUND is returned only by falling out of the loop, i.e. after every surveyor's
 *    records were retrieved and validated;
 *  - every failure path leaves through an exception and becomes SEARCH_INCOMPLETE or CANCELLED.
 */
export async function runSearch(params: RunSearchParams): Promise<SearchOutcome> {
  const { filters, applicationNumber, upstream, ctx, progress, onProgress, isCancelRequested } = params;
  try {
    const surveyors = await upstream.getSurveyors(filters, ctx);
    progress.totalSurveyors = surveyors.names.length;
    await onProgress();

    for (const surname of surveyors.names) {
      if (ctx.signal.aborted) throw ctx.signal.reason;
      if (await isCancelRequested()) return { status: 'CANCELLED' };

      const { records, skipped } = await upstream.getRecords(filters, surname, ctx);
      progress.skippedRecords += skipped;

      const match = records.find((record) => record.applNo === applicationNumber);
      progress.surveyorsChecked += 1;
      if (match) {
        return {
          status: 'FOUND',
          result: {
            applicationNumber: match.applNo,
            surveyor: match.surName ?? surname.trim(),
            applicationType: match.applType,
            allottedDate: match.allotedDate,
            surveyDate: match.dateOfSurvey,
            district: match.districtName,
            taluk: match.talukName,
          },
        };
      }
      await onProgress();
    }
    return { status: 'NOT_FOUND' };
  } catch (err) {
    if (err instanceof SearchCancelled) return { status: 'CANCELLED' };
    if (err instanceof SearchInterrupted) return { status: 'SEARCH_INCOMPLETE', reason: 'INTERRUPTED' };
    if (err instanceof SearchAbort) return { status: 'SEARCH_INCOMPLETE', reason: err.reason };
    throw err;
  }
}
