export const SEARCH_STATUSES = [
  'QUEUED',
  'RUNNING',
  'FOUND',
  'NOT_FOUND',
  'SEARCH_INCOMPLETE',
  'CANCELLED',
] as const;
export type SearchStatus = (typeof SEARCH_STATUSES)[number];

export const ACTIVE_STATUSES: readonly SearchStatus[] = ['QUEUED', 'RUNNING'];

export function isTerminalStatus(status: SearchStatus): boolean {
  return !ACTIVE_STATUSES.includes(status);
}

/** Why a search ended as SEARCH_INCOMPLETE. */
export type IncompleteReason =
  | 'UPSTREAM_UNAVAILABLE'
  | 'UPSTREAM_REJECTED'
  | 'INVALID_UPSTREAM_RESPONSE'
  | 'RATE_LIMITED'
  | 'CIRCUIT_OPEN'
  | 'DISPATCH_BUSY'
  | 'REQUEST_BUDGET_EXHAUSTED'
  | 'INTERRUPTED'
  | 'INTERNAL_ERROR';

export interface SearchFilters {
  districtCode: string;
  talukCode: string;
  fromDate: string;
  toDate: string;
}

export interface SearchResult {
  applicationNumber: string;
  surveyor: string;
  applicationType: string | null;
  allottedDate: string | null;
  surveyDate: string | null;
  district: string | null;
  taluk: string | null;
}

export interface SearchStatusResponse {
  searchId: string;
  status: SearchStatus;
  message: string;
  query: SearchFilters & { applicationNumber: string };
  surveyorsChecked: number;
  /** null until the surveyor list has been retrieved. */
  totalSurveyors: number | null;
  /** Outbound attempts made to the government service, retries included. */
  requestsMade: number;
  cacheHits: number;
  /** Upstream rows that had no usable application number and could not be compared. */
  skippedRecords: number;
  elapsedMs: number;
  createdAt: string;
  finishedAt?: string;
  /** Present only when status is FOUND. */
  result?: SearchResult;
  /** Present only when status is SEARCH_INCOMPLETE. */
  reason?: IncompleteReason;
  /** True when the answer came from the completed-search cache. */
  cached?: boolean;
  /** True when this request was attached to an identical search already in progress. */
  deduplicated?: boolean;
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: Array<{ field: string; message: string }>;
  };
}
