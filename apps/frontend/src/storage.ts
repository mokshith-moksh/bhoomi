import { SEARCH_STATUSES, searchIdSchema, type SearchStatus, type SearchStatusResponse } from '@bhoomojini/shared';

export interface RecentSearch {
  searchId: string;
  applicationNumber: string;
  status: SearchStatus;
  at: string;
}

const KEY = 'bhoomojini:recent-searches:v1';
const MAX_RECENT = 5;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const defaultStorage = (): StorageLike | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // storage can be blocked, e.g. in private browsing
  }
};

const isRecent = (value: unknown): value is RecentSearch => {
  const v = value as RecentSearch;
  return (
    typeof v === 'object' &&
    v !== null &&
    searchIdSchema.safeParse(v.searchId).success &&
    typeof v.applicationNumber === 'string' &&
    SEARCH_STATUSES.includes(v.status) &&
    typeof v.at === 'string'
  );
};

/** Recent searches live only in this browser; nothing is sent anywhere. */
export function loadRecent(storage: StorageLike | null = defaultStorage()): RecentSearch[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isRecent).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

export function rememberSearch(
  search: SearchStatusResponse,
  storage: StorageLike | null = defaultStorage(),
): RecentSearch[] {
  const entry: RecentSearch = {
    searchId: search.searchId,
    applicationNumber: search.query.applicationNumber,
    status: search.status,
    at: search.createdAt,
  };
  // One row per application number: a retry replaces the earlier attempt.
  const others = loadRecent(storage).filter(
    (r) => r.searchId !== entry.searchId && r.applicationNumber !== entry.applicationNumber,
  );
  const next = [entry, ...others].slice(0, MAX_RECENT);
  try {
    storage?.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage full or blocked: recent searches are a convenience only */
  }
  return next;
}

export function clearRecent(storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

const PARAM = 'search';

export function readSearchIdFromUrl(): string | null {
  const id = new URLSearchParams(window.location.search).get(PARAM);
  return id && searchIdSchema.safeParse(id).success ? id : null;
}

/** Keeps the search id in the address bar so a refresh (or a shared link) restores the search. */
export function writeSearchIdToUrl(searchId: string | null): void {
  const url = new URL(window.location.href);
  if (searchId) url.searchParams.set(PARAM, searchId);
  else url.searchParams.delete(PARAM);
  window.history.replaceState(null, '', url);
}
