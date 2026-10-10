import { randomUUID } from 'node:crypto';
import {
  ACTIVE_STATUSES,
  type CreateSearchInput,
  type IncompleteReason,
  type SearchFilters,
  type SearchStatusResponse,
} from '@bhoomojini/shared';
import type { Clock } from '../clock';
import { describeError, type Logger } from '../logger';
import { HttpError } from '../middleware/httpError';
import { runSearch, SearchCancelled, SearchInterrupted, type SearchOutcome } from '../queue/searchRunner';
import { keys } from '../redis/keys';
import { getJson, type KeyValueStore } from '../redis/store';
import type { UpstreamService } from './upstreamService';

/** What is persisted under bhoomojini:v1:job:{searchId}. */
interface JobState {
  view: SearchStatusResponse;
  createdAtMs: number;
  /** Refreshed while a server process is actively working on the search. */
  heartbeatAt: number;
  instanceId: string;
}

export interface SearchServiceOptions {
  cacheTtlSeconds: number;
  jobTtlSeconds: number;
  staleJobMs: number;
  heartbeatIntervalMs: number;
  maxActiveSearches: number;
  maxSearchDurationMs: number;
}

/**
 * Tells the host that background work is still running after the HTTP response was sent.
 * A long-lived server needs nothing here; a serverless host must be told or it freezes the process.
 */
export type KeepAlive = (work: Promise<unknown>) => void;

const INFLIGHT_TTL_MS = 30 * 60 * 1000;
const CANCEL_TTL_MS = 60 * 60 * 1000;

const INCOMPLETE_MESSAGES: Record<IncompleteReason, string> = {
  UPSTREAM_UNAVAILABLE:
    'The Bhoomojini service did not respond reliably, so not every surveyor could be checked. Please try again shortly.',
  UPSTREAM_REJECTED:
    'The Bhoomojini service rejected a request, so the search could not be completed. Check the district, taluk and dates.',
  INVALID_UPSTREAM_RESPONSE:
    'The Bhoomojini service returned data that could not be read, so the search could not be completed.',
  RATE_LIMITED:
    'The Bhoomojini service asked us to slow down. The search was stopped; please try again in a few minutes.',
  CIRCUIT_OPEN:
    'The Bhoomojini service is failing repeatedly, so requests are paused. Please try again in a few minutes.',
  DISPATCH_BUSY: 'Too many searches are waiting right now. Please try again in a minute.',
  REQUEST_BUDGET_EXHAUSTED:
    'The request limit for one search was reached before every surveyor was checked. Search again to continue: surveyors already checked are remembered for a few minutes.',
  INTERRUPTED:
    'The search was interrupted before every surveyor was checked. Search again to continue: surveyors already checked are remembered for a few minutes.',
  INTERNAL_ERROR: 'An unexpected error stopped the search before every surveyor was checked.',
};

export class SearchService {
  private readonly active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private shuttingDown = false;

  constructor(
    private readonly store: KeyValueStore,
    private readonly upstream: UpstreamService,
    private readonly clock: Clock,
    private readonly options: SearchServiceOptions,
    private readonly logger: Logger,
    private readonly keepAlive: KeepAlive = () => {},
    private readonly instanceId: string = randomUUID(),
  ) {}

  async create(input: CreateSearchInput): Promise<{ httpStatus: 200 | 202; body: SearchStatusResponse }> {
    const { applicationNumber, ...filters } = input;

    // 1. A completed answer for exactly these filters is returned as-is.
    const completed = await getJson<SearchStatusResponse>(this.store, keys.search(filters, applicationNumber));
    if (completed && (completed.status === 'FOUND' || completed.status === 'NOT_FOUND')) {
      return { httpStatus: 200, body: { ...completed, cached: true } };
    }

    // 2. An identical search that is still genuinely running is shared rather than repeated.
    const inflightKey = keys.inflight(filters, applicationNumber);
    const existing = await this.loadLiveJob(await this.store.get(inflightKey));
    if (existing) return { httpStatus: 202, body: { ...existing.view, deduplicated: true } };

    if (this.shuttingDown) {
      throw new HttpError(503, 'SHUTTING_DOWN', 'The server is restarting. Please try again in a moment.');
    }
    if (this.active.size >= this.options.maxActiveSearches) {
      throw new HttpError(503, 'SERVER_BUSY', 'Too many searches are running. Please try again in a minute.', undefined, {
        'Retry-After': '30',
      });
    }

    // 3. Persist the new search, then claim the in-flight slot atomically.
    const now = this.clock.now();
    const job: JobState = {
      view: {
        searchId: randomUUID(),
        status: 'QUEUED',
        message: 'Search queued successfully',
        query: { applicationNumber, ...filters },
        surveyorsChecked: 0,
        totalSurveyors: null,
        requestsMade: 0,
        cacheHits: 0,
        skippedRecords: 0,
        elapsedMs: 0,
        createdAt: new Date(now).toISOString(),
      },
      createdAtMs: now,
      heartbeatAt: now,
      instanceId: this.instanceId,
    };
    await this.saveJob(job);

    const claimed = await this.store.set(inflightKey, job.view.searchId, {
      ttlMs: INFLIGHT_TTL_MS,
      onlyIfAbsent: true,
    });
    if (!claimed) {
      const winner = await this.loadLiveJob(await this.store.get(inflightKey));
      if (winner) {
        await this.store.del(keys.job(job.view.searchId));
        return { httpStatus: 202, body: { ...winner.view, deduplicated: true } };
      }
      // The slot belonged to a search that died; take it over.
      await this.store.set(inflightKey, job.view.searchId, { ttlMs: INFLIGHT_TTL_MS });
    }

    const accepted = { ...job.view };
    this.start(job);
    return { httpStatus: 202, body: accepted };
  }

  async get(searchId: string): Promise<SearchStatusResponse | null> {
    const job = await getJson<JobState>(this.store, keys.job(searchId));
    if (!job) return null;
    if (this.isOrphaned(job)) await this.finishOrphan(job, { status: 'SEARCH_INCOMPLETE', reason: 'INTERRUPTED' });
    return job.view;
  }

  async cancel(searchId: string): Promise<SearchStatusResponse | null> {
    const job = await getJson<JobState>(this.store, keys.job(searchId));
    if (!job) return null;
    if (!ACTIVE_STATUSES.includes(job.view.status)) return job.view;

    if (this.isOrphaned(job)) {
      await this.finishOrphan(job, { status: 'CANCELLED' });
      return job.view;
    }
    // The flag reaches the search even when another instance is running it.
    await this.store.set(keys.jobCancel(searchId), '1', { ttlMs: CANCEL_TTL_MS });
    this.active.get(searchId)?.controller.abort(new SearchCancelled());
    return { ...job.view, message: 'Cancellation requested' };
  }

  /** Stops accepting work and marks every search this instance is running as interrupted. */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const { controller } of this.active.values()) controller.abort(new SearchInterrupted());
    await this.whenIdle();
  }

  async whenIdle(): Promise<void> {
    while (this.active.size > 0) {
      await Promise.allSettled([...this.active.values()].map((entry) => entry.done));
    }
  }

  private start(job: JobState): void {
    const controller = new AbortController();
    const id = job.view.searchId;
    const done = this.run(job, controller)
      .catch((err) => this.logger.error('search crashed', { searchId: id, error: describeError(err) }))
      .finally(() => this.active.delete(id));
    this.active.set(id, { controller, done });
    this.keepAlive(done);
  }

  private async run(job: JobState, controller: AbortController): Promise<void> {
    const view = job.view;
    const filters: SearchFilters = {
      districtCode: view.query.districtCode,
      talukCode: view.query.talukCode,
      fromDate: view.query.fromDate,
      toDate: view.query.toDate,
    };
    const stats = { requestsMade: 0, cacheHits: 0 };

    // Writes are chained so a slow heartbeat write can never land after, and undo, a newer one.
    let writes: Promise<void> = Promise.resolve();
    const persist = () => {
      view.requestsMade = stats.requestsMade;
      view.cacheHits = stats.cacheHits;
      const snapshot = () => this.saveJob(job);
      writes = writes.then(snapshot, snapshot);
      return writes;
    };

    const cancelRequested = async () => (await this.store.get(keys.jobCancel(view.searchId))) !== null;

    let heartbeat: NodeJS.Timeout | undefined;
    if (this.options.heartbeatIntervalMs > 0) {
      heartbeat = setInterval(() => {
        void (async () => {
          if (await cancelRequested()) controller.abort(new SearchCancelled());
          else await persist();
        })().catch((err) => this.logger.warn('heartbeat failed', { error: describeError(err) }));
      }, this.options.heartbeatIntervalMs);
      heartbeat.unref();
    }

    // Stop cleanly before a host-imposed time limit would kill the process mid-search.
    let deadline: NodeJS.Timeout | undefined;
    if (this.options.maxSearchDurationMs > 0) {
      deadline = setTimeout(() => controller.abort(new SearchInterrupted()), this.options.maxSearchDurationMs);
      deadline.unref();
    }

    let outcome: SearchOutcome;
    try {
      view.status = 'RUNNING';
      view.message = 'Retrieving the surveyor list';
      await persist();
      outcome = await runSearch({
        filters,
        applicationNumber: view.query.applicationNumber,
        upstream: this.upstream,
        ctx: { signal: controller.signal, stats },
        progress: view,
        onProgress: () => {
          view.message = 'Searching application records';
          return persist();
        },
        isCancelRequested: cancelRequested,
      });
    } catch (err) {
      this.logger.error('search failed unexpectedly', { searchId: view.searchId, error: describeError(err) });
      outcome = { status: 'SEARCH_INCOMPLETE', reason: 'INTERNAL_ERROR' };
    } finally {
      clearInterval(heartbeat);
      clearTimeout(deadline);
    }

    this.applyOutcome(job, outcome);
    view.requestsMade = stats.requestsMade;
    view.cacheHits = stats.cacheHits;
    this.logger.info('search finished', {
      searchId: view.searchId,
      status: view.status,
      reason: view.reason,
      surveyorsChecked: view.surveyorsChecked,
      totalSurveyors: view.totalSurveyors,
      requestsMade: view.requestsMade,
      cacheHits: view.cacheHits,
      elapsedMs: view.elapsedMs,
    });
    await writes.catch(() => {});
    await this.persistTerminal(job);
  }

  private applyOutcome(job: JobState, outcome: SearchOutcome): void {
    const view = job.view;
    const now = this.clock.now();
    view.status = outcome.status;
    view.finishedAt = new Date(now).toISOString();
    view.elapsedMs = now - job.createdAtMs;
    delete view.result;
    delete view.reason;

    switch (outcome.status) {
      case 'FOUND':
        view.result = outcome.result;
        view.message = `Application found. It is allotted to surveyor ${outcome.result.surveyor}.`;
        break;
      case 'NOT_FOUND':
        view.message =
          view.totalSurveyors === 0
            ? 'No surveyors are listed for this district, taluk and date range, so there were no application records to search. Check the codes and dates.'
            : `All ${view.totalSurveyors} surveyors were checked and this application number was not found for the selected district, taluk and dates.`;
        if (view.skippedRecords > 0) {
          view.message += ` Note: ${view.skippedRecords} record(s) from the service had no application number and could not be compared.`;
        }
        break;
      case 'SEARCH_INCOMPLETE':
        view.reason = outcome.reason;
        view.message = INCOMPLETE_MESSAGES[outcome.reason];
        break;
      case 'CANCELLED':
        view.message = 'Search cancelled.';
        break;
    }
  }

  /** Only FOUND and NOT_FOUND are ever written to the completed-search cache. */
  private async persistTerminal(job: JobState): Promise<void> {
    const { view } = job;
    const { applicationNumber, ...filters } = view.query;
    try {
      await this.saveJob(job);
      if (view.status === 'FOUND' || view.status === 'NOT_FOUND') {
        await this.store.set(keys.search(filters, applicationNumber), JSON.stringify(view), {
          ttlMs: this.options.cacheTtlSeconds * 1000,
        });
      }
      await this.store.deleteIfEquals(keys.inflight(filters, applicationNumber), view.searchId);
      await this.store.del(keys.jobCancel(view.searchId));
    } catch (err) {
      // If this write is lost the job stays RUNNING in Redis and is later reported as interrupted.
      this.logger.error('could not persist final search state', {
        searchId: view.searchId,
        error: describeError(err),
      });
    }
  }

  private async saveJob(job: JobState): Promise<void> {
    const now = this.clock.now();
    job.heartbeatAt = now;
    if (ACTIVE_STATUSES.includes(job.view.status)) job.view.elapsedMs = now - job.createdAtMs;
    await this.store.set(keys.job(job.view.searchId), JSON.stringify(job), {
      ttlMs: this.options.jobTtlSeconds * 1000,
    });
  }

  private async loadLiveJob(searchId: string | null): Promise<JobState | null> {
    if (!searchId) return null;
    const job = await getJson<JobState>(this.store, keys.job(searchId));
    if (!job || !ACTIVE_STATUSES.includes(job.view.status) || this.isOrphaned(job)) return null;
    return job;
  }

  /**
   * A search still marked active whose heartbeat has stopped: the process running it died or
   * was restarted. Nothing resumes such a search automatically, so it must never be left
   * looking as if it were still in progress.
   */
  private isOrphaned(job: JobState): boolean {
    return (
      ACTIVE_STATUSES.includes(job.view.status) &&
      !this.active.has(job.view.searchId) &&
      this.clock.now() - job.heartbeatAt > this.options.staleJobMs
    );
  }

  private async finishOrphan(job: JobState, outcome: SearchOutcome): Promise<void> {
    this.applyOutcome(job, outcome);
    await this.persistTerminal(job);
  }
}
