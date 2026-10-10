import type { SearchFilters } from '@bhoomojini/shared';

const PREFIX = 'bhoomojini:v1';

const scope = (f: SearchFilters) => `${f.districtCode}:${f.talukCode}:${f.fromDate}:${f.toDate}`;

/** Free-text key parts are URI-encoded so they can never introduce extra ':' segments. */
const part = (value: string) => encodeURIComponent(value);

export const keys = {
  surveyors: (f: SearchFilters) => `${PREFIX}:surveyors:${scope(f)}`,
  records: (f: SearchFilters, surname: string) => `${PREFIX}:records:${scope(f)}:${part(surname)}`,
  /** Completed (FOUND / NOT_FOUND) result for one application number and filter set. */
  search: (f: SearchFilters, applicationNumber: string) =>
    `${PREFIX}:search:${scope(f)}:${part(applicationNumber)}`,
  /** Id of the search currently working on this application number and filter set. */
  inflight: (f: SearchFilters, applicationNumber: string) =>
    `${PREFIX}:inflight:${scope(f)}:${part(applicationNumber)}`,
  job: (searchId: string) => `${PREFIX}:job:${searchId}`,
  jobCancel: (searchId: string) => `${PREFIX}:job:${searchId}:cancel`,
  dispatchLock: `${PREFIX}:dispatch:lock`,
  dispatchNextStart: `${PREFIX}:dispatch:next-start`,
  dispatchBlock: `${PREFIX}:dispatch:block`,
  dispatchFailures: `${PREFIX}:dispatch:failures`,
};
