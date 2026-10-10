import type { SearchResult, SearchStatus, SearchStatusResponse } from '@bhoomojini/shared';

export const STATUS_LABELS: Record<SearchStatus, string> = {
  QUEUED: 'Queued',
  RUNNING: 'Searching',
  FOUND: 'Found',
  NOT_FOUND: 'Not found',
  SEARCH_INCOMPLETE: 'Search incomplete',
  CANCELLED: 'Cancelled',
};

const orDash = (value: string | null) => value ?? '—';

export function resultRows(result: SearchResult): Array<[label: string, value: string]> {
  return [
    ['Application number', result.applicationNumber],
    ['Surveyor', result.surveyor],
    ['Application type', orDash(result.applicationType)],
    ['Allotted date', orDash(result.allottedDate)],
    ['Survey date', orDash(result.surveyDate)],
    ['District', orDash(result.district)],
    ['Taluk', orDash(result.taluk)],
  ];
}

export function resultAsText(result: SearchResult): string {
  return resultRows(result)
    .map(([label, value]) => `${label}: ${value}`)
    .join('\n');
}

/** Percentage of surveyors checked, or null while the total is still unknown. */
export function progressPercent(search: Pick<SearchStatusResponse, 'surveyorsChecked' | 'totalSurveyors'>): number | null {
  if (search.totalSurveyors === null) return null;
  if (search.totalSurveyors === 0) return 100;
  return Math.min(100, Math.round((search.surveyorsChecked / search.totalSurveyors) * 100));
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}
