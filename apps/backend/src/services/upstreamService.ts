import type { IncompleteReason, SearchFilters } from '@bhoomojini/shared';
import type { z } from 'zod';
import type { Clock } from '../clock';
import { describeError, type Logger } from '../logger';
import { DispatchBlockedError, type GlobalDispatcher } from '../queue/dispatcher';
import { keys } from '../redis/keys';
import { getJson, type KeyValueStore } from '../redis/store';
import {
  recordListSchema,
  surveyorListSchema,
  type RecordList,
  type SurveyorList,
} from '../validators/upstream';
import type { AttemptOutcome, GovClient } from './govClient';

/** The search cannot be completed; carries the reason reported to the user. */
export class SearchAbort extends Error {
  override name = 'SearchAbort';
  constructor(readonly reason: IncompleteReason) {
    super(reason);
  }
}

export interface SearchContext {
  signal: AbortSignal;
  /** Mutated as the search proceeds. */
  stats: { requestsMade: number; cacheHits: number };
}

export interface UpstreamOptions {
  maxRequestsPerSearch: number;
  maxRetries: number;
  cacheTtlSeconds: number;
  backoffBaseMs: number;
}

/** Cache-first access to the two government endpoints, with retries and a per-search budget. */
export class UpstreamService {
  constructor(
    private readonly store: KeyValueStore,
    private readonly dispatcher: GlobalDispatcher,
    private readonly gov: GovClient,
    private readonly clock: Clock,
    private readonly options: UpstreamOptions,
    private readonly logger: Logger,
  ) {}

  getSurveyors(filters: SearchFilters, ctx: SearchContext): Promise<SurveyorList> {
    return this.cached(keys.surveyors(filters), surveyorListSchema, ctx, (signal) =>
      this.gov.fetchSurveyors(filters, signal),
    );
  }

  getRecords(filters: SearchFilters, surname: string, ctx: SearchContext): Promise<RecordList> {
    return this.cached(keys.records(filters, surname), recordListSchema, ctx, (signal) =>
      this.gov.fetchRecords(filters, surname, signal),
    );
  }

  private async cached<T>(
    key: string,
    schema: z.ZodType<T>,
    ctx: SearchContext,
    call: (signal: AbortSignal) => Promise<AttemptOutcome<T>>,
  ): Promise<T> {
    // Cached entries are re-validated on the way out; anything unexpected is treated as a miss.
    const readCache = async (): Promise<T | undefined> => {
      const parsed = schema.safeParse(await getJson<unknown>(this.store, key));
      return parsed.success ? parsed.data : undefined;
    };

    const early = await readCache();
    if (early !== undefined) {
      ctx.stats.cacheHits += 1;
      return early;
    }

    for (let attempt = 0; ; attempt += 1) {
      if (ctx.stats.requestsMade >= this.options.maxRequestsPerSearch) {
        throw new SearchAbort('REQUEST_BUDGET_EXHAUSTED');
      }

      let dispatched;
      try {
        dispatched = await this.dispatcher.execute<T>({
          signal: ctx.signal,
          precheck: readCache,
          attempt: (signal) => {
            ctx.stats.requestsMade += 1;
            return call(signal);
          },
        });
      } catch (err) {
        if (err instanceof DispatchBlockedError) {
          throw new SearchAbort(err.reason === 'BUSY' ? 'DISPATCH_BUSY' : err.reason);
        }
        throw err;
      }

      if (!dispatched.sent) {
        ctx.stats.cacheHits += 1;
        return dispatched.value;
      }

      const outcome = dispatched.outcome;
      if (outcome.kind === 'ok') {
        // Only validated, successful responses are ever cached. A failed write is not fatal.
        await this.store
          .set(key, JSON.stringify(outcome.value), { ttlMs: this.options.cacheTtlSeconds * 1000 })
          .catch((err) => this.logger.warn('cache write failed', { error: describeError(err) }));
        return outcome.value;
      }
      if (outcome.kind === 'rejected') {
        this.logger.warn('upstream rejected request', { status: outcome.status });
        throw new SearchAbort('UPSTREAM_REJECTED');
      }

      this.logger.warn('upstream attempt failed', {
        kind: outcome.kind,
        attempt: attempt + 1,
        detail: 'detail' in outcome ? outcome.detail : undefined,
      });
      if (attempt >= this.options.maxRetries) {
        if (outcome.kind === 'rate_limited') throw new SearchAbort('RATE_LIMITED');
        if (outcome.kind === 'invalid') throw new SearchAbort('INVALID_UPSTREAM_RESPONSE');
        throw new SearchAbort('UPSTREAM_UNAVAILABLE');
      }
      // After a 429 the dispatcher itself holds every request back for the cooldown.
      if (outcome.kind !== 'rate_limited') {
        const ceiling = this.options.backoffBaseMs * 2 ** attempt;
        const delay = ceiling / 2 + this.clock.random() * (ceiling / 2);
        await this.clock.sleep(Math.round(delay), ctx.signal);
      }
    }
  }
}
