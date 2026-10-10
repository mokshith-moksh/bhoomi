import { isTerminalStatus, type CreateSearchInput, type SearchStatusResponse } from '@bhoomojini/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { MAX_POLL_FAILURES, MAX_WATCH_MS, POLL_INTERVAL_MS } from './config';

export interface SearchError {
  message: string;
  /** Field-level validation messages from the server, keyed by field name. */
  fields: Record<string, string>;
  /** When set, "Check again" can re-attach to this search. */
  resumableId?: string;
}

export interface SearchState {
  /** idle: nothing yet. submitting: waiting for the server to accept. watching: polling. settled: terminal. */
  phase: 'idle' | 'submitting' | 'watching' | 'settled';
  search: SearchStatusResponse | null;
  error: SearchError | null;
  /** Transient, non-fatal information such as "retrying". */
  notice: string | null;
  cancelling: boolean;
}

const INITIAL: SearchState = { phase: 'idle', search: null, error: null, notice: null, cancelling: false };

const toError = (err: unknown, resumableId?: string): SearchError => {
  if (err instanceof ApiError) {
    return {
      message: err.message,
      fields: Object.fromEntries(err.details.map((d) => [d.field, d.message])),
      resumableId: err.status === 404 ? undefined : resumableId,
    };
  }
  return { message: 'Something went wrong. Please try again.', fields: {}, resumableId };
};

export function useSearch(onUpdate?: (search: SearchStatusResponse) => void) {
  const [state, setState] = useState<SearchState>(INITIAL);
  // Every start/resume/reset bumps the run number; responses from older runs are ignored.
  const run = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;

  const stop = useCallback(() => {
    run.current += 1;
    clearTimeout(timer.current);
    return run.current;
  }, []);

  useEffect(() => () => void stop(), [stop]);

  const watch = useCallback((searchId: string, runId: number) => {
    const startedAt = Date.now();
    let failures = 0;

    const schedule = (delay: number) => {
      timer.current = setTimeout(tick, delay);
    };

    const tick = async () => {
      if (run.current !== runId) return;
      if (Date.now() - startedAt > MAX_WATCH_MS) {
        setState((s) => ({
          ...s,
          phase: 'settled',
          notice: null,
          error: {
            message: 'This search is taking much longer than expected, so this page has stopped checking on it.',
            fields: {},
            resumableId: searchId,
          },
        }));
        return;
      }
      try {
        const search = await api.getSearch(searchId);
        if (run.current !== runId) return;
        failures = 0;
        onUpdateRef.current?.(search);
        if (isTerminalStatus(search.status)) {
          setState({ phase: 'settled', search, error: null, notice: null, cancelling: false });
          return; // terminal: polling stops here
        }
        setState((s) => ({ ...s, phase: 'watching', search, error: null, notice: null }));
        schedule(POLL_INTERVAL_MS);
      } catch (err) {
        if (run.current !== runId) return;
        failures += 1;
        const gone = err instanceof ApiError && err.status === 404;
        if (gone || failures >= MAX_POLL_FAILURES) {
          setState((s) => ({
            ...s,
            phase: 'settled',
            notice: null,
            cancelling: false,
            error: gone
              ? { message: 'This search has expired or does not exist. Please search again.', fields: {} }
              : {
                  message: 'Lost contact with the server while checking progress. The search may still be running.',
                  fields: {},
                  resumableId: searchId,
                },
          }));
          return;
        }
        setState((s) => ({
          ...s,
          notice: `Connection problem. Retrying (${failures} of ${MAX_POLL_FAILURES - 1})…`,
        }));
        schedule(Math.min(POLL_INTERVAL_MS * 2 ** failures, 15000));
      }
    };

    void tick();
  }, []);

  const start = useCallback(
    async (input: CreateSearchInput) => {
      const runId = stop();
      setState({ ...INITIAL, phase: 'submitting' });
      const wakeNotice = setTimeout(() => {
        if (run.current === runId) {
          setState((s) => ({ ...s, notice: 'The server is waking up. This can take up to a minute…' }));
        }
      }, 5000);
      try {
        const search = await api.createSearch(input);
        if (run.current !== runId) return;
        onUpdateRef.current?.(search);
        if (isTerminalStatus(search.status)) {
          setState({ ...INITIAL, phase: 'settled', search });
        } else {
          setState({ ...INITIAL, phase: 'watching', search });
          timer.current = setTimeout(() => watch(search.searchId, runId), POLL_INTERVAL_MS);
        }
      } catch (err) {
        if (run.current !== runId) return;
        setState({ ...INITIAL, phase: 'settled', error: toError(err) });
      } finally {
        clearTimeout(wakeNotice);
      }
    },
    [stop, watch],
  );

  /** Re-attaches to an existing search, e.g. after a page refresh. */
  const resume = useCallback(
    (searchId: string) => {
      const runId = stop();
      setState((s) => ({ ...INITIAL, phase: 'watching', search: s.search?.searchId === searchId ? s.search : null }));
      watch(searchId, runId);
    },
    [stop, watch],
  );

  const cancel = useCallback(async () => {
    const searchId = state.search?.searchId;
    if (!searchId || state.phase !== 'watching') return;
    setState((s) => ({ ...s, cancelling: true, notice: 'Cancelling…' }));
    try {
      await api.cancelSearch(searchId);
      // Polling continues and will pick up the CANCELLED state.
    } catch (err) {
      setState((s) => ({
        ...s,
        cancelling: false,
        notice: `Could not cancel: ${err instanceof ApiError ? err.message : 'unknown error'}`,
      }));
    }
  }, [state.search?.searchId, state.phase]);

  const reset = useCallback(() => {
    stop();
    setState(INITIAL);
  }, [stop]);

  return { state, start, resume, cancel, reset };
}
