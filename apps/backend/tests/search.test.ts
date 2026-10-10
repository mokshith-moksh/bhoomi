import { describe, expect, it } from 'vitest';
import { buildServices } from '../src/container';
import { silentLogger } from '../src/logger';
import { keys } from '../src/redis/keys';
import { createWorld, doubleEncoded, FILTERS, input, recordRow, replies, surveyorRow } from './harness';

const TARGET = '23060226995752';
const THREE = { ALPHA: ['23060200000001'], VINODBK: ['23060200000002', TARGET], OMEGA: ['23060200000003'] };

describe('finding an application', () => {
  it('returns the exact matching surveyor and stops immediately', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE);

    const result = await search(TARGET);

    expect(result.status).toBe('FOUND');
    expect(result.result).toEqual({
      applicationNumber: TARGET,
      surveyor: 'VINODBK',
      applicationType: 'TR',
      allottedDate: '25/06/2026',
      surveyDate: '06/07/2026',
      district: 'ಹಾಸನ',
      taluk: 'ಅರಕಲಗೂಡು',
    });
    // Surveyor list + ALPHA + VINODBK. OMEGA is never requested.
    expect(gov.calls).toHaveLength(3);
    expect(gov.callsFor('OMEGA')).toHaveLength(0);
    expect(result).toMatchObject({ surveyorsChecked: 2, totalSurveyors: 3, requestsMade: 3, cacheHits: 0 });
  });

  it('sends the observed payload shapes to the two fixed endpoints', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE);
    await search(TARGET);

    expect(gov.calls[0]).toMatchObject({
      endpoint: 'surveyors',
      payload: { Districtcode: '23', talukacode: '6', FromDate: '2026-02-02', ToDate: '2026-07-08' },
    });
    expect(gov.calls[1]).toMatchObject({
      endpoint: 'records',
      payload: { Districtcode: 23, talukacode: 6, FromDate: '2026-02-02', ToDate: '2026-07-08', Surname: 'ALPHA' },
    });
  });

  it('only searches surveyors of the requested taluk', async () => {
    const { gov, search } = createWorld();
    gov.seed({ MINE: [TARGET] });
    gov.surveyorRows = [surveyorRow('OTHER1', 1), surveyorRow('OTHER2', 8), surveyorRow('MINE', 6)];

    const result = await search(TARGET);

    expect(result.status).toBe('FOUND');
    expect(result.totalSurveyors).toBe(1);
    expect(gov.calls.filter((c) => c.endpoint === 'records').map((c) => c.payload.Surname)).toEqual(['MINE']);
  });

  it('compares application numbers as exact strings, never as numbers', async () => {
    const { gov, search } = createWorld();
    gov.seed({ A: ['0012345678'], B: ['12345678'] });

    expect((await search('12345678')).result?.surveyor).toBe('B');
    expect((await search('0012345678')).result?.surveyor).toBe('A');
    expect((await search('123456780')).status).toBe('NOT_FOUND');
  });

  it('does not infer a surveyor from a shared prefix', async () => {
    const { gov, search } = createWorld();
    gov.seed({ A: ['23060226995752'] });
    expect((await search('2306022699575')).status).toBe('NOT_FOUND');
  });
});

describe('not found', () => {
  it('reports NOT_FOUND only after every surveyor was checked', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE);

    const result = await search('99999999999999');

    expect(result.status).toBe('NOT_FOUND');
    expect(result).toMatchObject({ surveyorsChecked: 3, totalSurveyors: 3, requestsMade: 4 });
    expect(result.result).toBeUndefined();
    expect(result.message).toContain('All 3 surveyors were checked');
  });

  it('de-duplicates repeated surveyor names', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE);
    gov.surveyorRows.push(surveyorRow('ALPHA'), surveyorRow('OMEGA'), surveyorRow('ALPHA'));

    const result = await search('99999999999999');

    expect(result).toMatchObject({ status: 'NOT_FOUND', totalSurveyors: 3, surveyorsChecked: 3 });
    expect(gov.callsFor('ALPHA')).toHaveLength(1);
  });

  it('treats a surveyor with an empty record list as checked', async () => {
    const { gov, search } = createWorld();
    gov.seed({ A: [], B: ['1111111111'] });
    expect(await search('99999999999999')).toMatchObject({ status: 'NOT_FOUND', surveyorsChecked: 2 });
  });

  it('explains when the filters match no surveyors at all', async () => {
    const { gov, search } = createWorld();
    gov.surveyorRows = [surveyorRow('ELSEWHERE', 3)];

    const result = await search(TARGET);

    expect(result).toMatchObject({ status: 'NOT_FOUND', totalSurveyors: 0, surveyorsChecked: 0 });
    expect(result.message).toContain('No surveyors are listed');
  });

  it('counts rows that had no application number and mentions them', async () => {
    const { gov, search } = createWorld();
    gov.seed({ A: ['1111111111'] });
    gov.records.get('A')!.push(recordRow('A', null), recordRow('A', '   '));

    const result = await search(TARGET);

    expect(result).toMatchObject({ status: 'NOT_FOUND', skippedRecords: 2 });
    expect(result.message).toContain('2 record(s)');
  });
});

describe('malformed and empty upstream responses', () => {
  it.each([
    ['an empty body', ''],
    ['invalid JSON', '<html>Service Unavailable</html>'],
    ['a JSON object instead of an array', '{"Message":"error"}'],
    ['an array of non-objects', '[1,2,3]'],
    ['a double-encoded non-array', JSON.stringify('"oops"')],
  ])('never reports NOT_FOUND when a surveyor returns %s', async (_label, body) => {
    const { gov, search } = createWorld();
    gov.seed(THREE).forever('VINODBK', replies.body(body));

    const result = await search('99999999999999');

    expect(result.status).toBe('SEARCH_INCOMPLETE');
    expect(result.reason).toBe('INVALID_UPSTREAM_RESPONSE');
    expect(gov.callsFor('VINODBK')).toHaveLength(3); // initial attempt + 2 retries
    expect(gov.callsFor('OMEGA')).toHaveLength(0);
  });

  it('recovers when a malformed response is followed by a good one', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE).once('VINODBK', replies.body('not json'));

    const result = await search(TARGET);

    expect(result.status).toBe('FOUND');
    expect(result.requestsMade).toBe(4);
  });

  it('is incomplete when the surveyor list itself is unreadable', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE).forever('surveyors', replies.body('[{"Sur_name":null,"TalukCode":6}]'));

    const result = await search(TARGET);

    expect(result).toMatchObject({ status: 'SEARCH_INCOMPLETE', reason: 'INVALID_UPSTREAM_RESPONSE', totalSurveyors: null });
  });

  it('accepts a plain (not double-encoded) array too', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE).once('surveyors', replies.body(JSON.stringify([surveyorRow('VINODBK')])));
    expect((await search(TARGET)).status).toBe('FOUND');
  });
});

describe('network failures, timeouts and HTTP errors', () => {
  it('retries a transient network failure and still finds the match', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE).once('ALPHA', replies.networkError(), replies.status(503));

    const result = await search(TARGET);

    expect(result.status).toBe('FOUND');
    expect(gov.callsFor('ALPHA')).toHaveLength(3);
  });

  it('is SEARCH_INCOMPLETE, not NOT_FOUND, when a surveyor stays unreachable', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE).forever('OMEGA', replies.networkError());

    const result = await search('99999999999999');

    expect(result).toMatchObject({ status: 'SEARCH_INCOMPLETE', reason: 'UPSTREAM_UNAVAILABLE', surveyorsChecked: 2 });
    expect(gov.callsFor('OMEGA')).toHaveLength(3);
  });

  it('backs off exponentially between retries', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE).forever('ALPHA', replies.status(500));
    await search(TARGET);

    const [first, second, third] = gov.callsFor('ALPHA').map((c) => c.at);
    expect(second! - first!).toBeGreaterThanOrEqual(750);
    expect(third! - second!).toBeGreaterThanOrEqual(1500);
  });

  it('times out a request that never answers', async () => {
    const { gov, search } = createWorld({ httpTimeoutMs: 40 });
    gov.seed(THREE).forever('surveyors', replies.hang());

    const result = await search(TARGET);

    expect(result).toMatchObject({ status: 'SEARCH_INCOMPLETE', reason: 'UPSTREAM_UNAVAILABLE', requestsMade: 3 });
  });

  it('does not retry a non-retryable HTTP status', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE).forever('ALPHA', replies.status(400));

    const result = await search(TARGET);

    expect(result).toMatchObject({ status: 'SEARCH_INCOMPLETE', reason: 'UPSTREAM_REJECTED' });
    expect(gov.callsFor('ALPHA')).toHaveLength(1);
  });
});

describe('HTTP 429 and Retry-After', () => {
  it('waits out Retry-After before sending anything else', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE).once('ALPHA', replies.status(429, { 'Retry-After': '7' }));

    const result = await search(TARGET);

    expect(result.status).toBe('FOUND');
    const [limited, retried] = gov.callsFor('ALPHA');
    expect(retried!.at - limited!.at).toBeGreaterThanOrEqual(7000);
  });

  it('applies a default cooldown when Retry-After is missing', async () => {
    const { gov, search, config } = createWorld();
    gov.seed(THREE).once('ALPHA', replies.status(429));
    await search(TARGET);

    const [limited, retried] = gov.callsFor('ALPHA');
    expect(retried!.at - limited!.at).toBeGreaterThanOrEqual(config.defaultRetryAfterMs);
  });

  it('stops the search when the cooldown is too long, and keeps everyone else paused', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE).once('ALPHA', replies.status(429, { 'Retry-After': '600' }));

    const first = await search(TARGET);
    expect(first).toMatchObject({ status: 'SEARCH_INCOMPLETE', reason: 'RATE_LIMITED' });
    const sent = gov.calls.length;

    // A different search must not send anything during the cooldown either.
    const second = await search('99999999999999');
    expect(second).toMatchObject({ status: 'SEARCH_INCOMPLETE', reason: 'RATE_LIMITED' });
    expect(gov.calls).toHaveLength(sent);
  });

  it('resumes normally once the cooldown has passed', async () => {
    const { gov, search, clock } = createWorld();
    gov.seed(THREE).once('ALPHA', replies.status(429, { 'Retry-After': '600' }));
    await search(TARGET);

    clock.advance(601_000);
    expect((await search(TARGET)).status).toBe('FOUND');
  });
});

describe('caching', () => {
  it('reuses cached upstream responses across different searches', async () => {
    const { gov, search } = createWorld();
    gov.seed(THREE);
    await search('99999999999999');
    expect(gov.calls).toHaveLength(4);

    const second = await search(TARGET);

    expect(second.status).toBe('FOUND');
    expect(gov.calls).toHaveLength(4);
    expect(second).toMatchObject({ requestsMade: 0, cacheHits: 3 });
  });

  it('expires upstream caches after the TTL', async () => {
    const { gov, search, clock, config } = createWorld();
    gov.seed(THREE);
    await search('99999999999999');

    clock.advance(config.cacheTtlSeconds * 1000 + 1);
    const again = await search('88888888888888');

    expect(again).toMatchObject({ status: 'NOT_FOUND', requestsMade: 4, cacheHits: 0 });
    expect(gov.calls).toHaveLength(8);
  });

  it('answers a repeated search from the completed-search cache', async () => {
    const { gov, service, search } = createWorld();
    gov.seed(THREE);
    const first = await search(TARGET);

    const repeat = await service.create(input(TARGET));

    expect(repeat.httpStatus).toBe(200);
    expect(repeat.body).toMatchObject({ status: 'FOUND', cached: true, searchId: first.searchId });
    expect(repeat.body.result?.surveyor).toBe('VINODBK');
  });

  it('keeps cache entries for different filters apart', async () => {
    const { gov, service, search } = createWorld();
    gov.seed(THREE);
    await search(TARGET);
    const before = gov.calls.length;

    const other = await service.create(input(TARGET, { toDate: '2026-07-09' }));
    await service.whenIdle();

    expect(other.httpStatus).toBe(202);
    expect(gov.calls.length).toBeGreaterThan(before);
  });

  it('never caches an incomplete search as a result, nor a failed upstream response', async () => {
    const { gov, service, search, store } = createWorld();
    gov.seed(THREE).once('OMEGA', replies.status(500), replies.status(500), replies.status(500));

    expect((await search('99999999999999')).status).toBe('SEARCH_INCOMPLETE');
    expect(await store.get(keys.search(FILTERS, '99999999999999'))).toBeNull();
    expect(await store.get(keys.records(FILTERS, 'OMEGA'))).toBeNull();

    // Retrying is a fresh search that reuses the two surveyors already checked.
    const retry = await service.create(input('99999999999999'));
    expect(retry.httpStatus).toBe(202);
    await service.whenIdle();
    expect(await service.get(retry.body.searchId)).toMatchObject({ status: 'NOT_FOUND', requestsMade: 1, cacheHits: 3 });
  });

  it('ignores a corrupted cache entry instead of trusting it', async () => {
    const { gov, search, store } = createWorld();
    gov.seed(THREE);
    await store.set(keys.records(FILTERS, 'VINODBK'), '{"records":"nope"}');

    expect((await search(TARGET)).status).toBe('FOUND');
    expect(gov.callsFor('VINODBK')).toHaveLength(1);
  });
});

describe('request budget', () => {
  const MANY = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`S${i}`, [`100000000${i}`]]));

  it('stops as SEARCH_INCOMPLETE when the budget runs out', async () => {
    const { gov, search } = createWorld({ maxRequestsPerSearch: 5 });
    gov.seed(MANY);

    const result = await search('99999999999999');

    expect(result).toMatchObject({
      status: 'SEARCH_INCOMPLETE',
      reason: 'REQUEST_BUDGET_EXHAUSTED',
      requestsMade: 5,
      surveyorsChecked: 4,
      totalSurveyors: 8,
    });
    expect(gov.calls).toHaveLength(5);
  });

  it('counts retries against the budget', async () => {
    const { gov, search } = createWorld({ maxRequestsPerSearch: 3 });
    gov.seed(MANY).forever('S0', replies.status(500));

    const result = await search('99999999999999');

    expect(result).toMatchObject({ status: 'SEARCH_INCOMPLETE', requestsMade: 3 });
    expect(gov.calls).toHaveLength(3);
  });

  it('lets a follow-up search continue from the cached progress', async () => {
    const { gov, search } = createWorld({ maxRequestsPerSearch: 5 });
    gov.seed(MANY);
    await search('99999999999999');

    const resumed = await search('99999999999999');

    expect(resumed).toMatchObject({ status: 'NOT_FOUND', surveyorsChecked: 8, cacheHits: 5, requestsMade: 4 });
  });
});

describe('cancellation', () => {
  it('stops a running search and reports CANCELLED', async () => {
    const { gov, service } = createWorld();
    gov.seed(THREE).forever('VINODBK', replies.hang());

    const { body } = await service.create(input(TARGET));
    while (gov.callsFor('VINODBK').length === 0) await new Promise((r) => setImmediate(r));
    const response = await service.cancel(body.searchId);
    expect(response?.message).toBe('Cancellation requested');
    await service.whenIdle();

    const final = await service.get(body.searchId);
    expect(final).toMatchObject({ status: 'CANCELLED', surveyorsChecked: 1 });
    expect(gov.callsFor('OMEGA')).toHaveLength(0);
  });

  it('honours a cancellation requested through another instance', async () => {
    const { gov, service, instance } = createWorld();
    gov.seed(THREE);
    const other = instance();
    let cancelled = false;
    gov.forever('ALPHA', async () => {
      if (!cancelled) {
        cancelled = true;
        await other.cancel(started.body.searchId);
      }
      return doubleEncoded([]);
    });

    const started = await service.create(input(TARGET));
    await service.whenIdle();

    expect((await service.get(started.body.searchId))?.status).toBe('CANCELLED');
    expect(gov.callsFor('VINODBK')).toHaveLength(0);
  });

  it('does not cache a cancelled search and leaves a finished one untouched', async () => {
    const { gov, service, search, store } = createWorld();
    gov.seed(THREE);
    const done = await search(TARGET);

    expect((await service.cancel(done.searchId))?.status).toBe('FOUND');
    expect(await service.cancel('00000000-0000-4000-8000-000000000000')).toBeNull();
    expect(await store.get(keys.search(FILTERS, 'never-searched'))).toBeNull();
  });
});

describe('process restart and interrupted searches', () => {
  it('reports a search whose process died as SEARCH_INCOMPLETE', async () => {
    const { gov, service, instance, clock, config } = createWorld();
    gov.seed(THREE).forever('VINODBK', replies.hang());
    const { body } = await service.create(input('99999999999999'));
    while (gov.callsFor('VINODBK').length === 0) await new Promise((r) => setImmediate(r));

    // The first process is now "dead": a fresh instance only has what is in Redis.
    const restarted = instance();
    expect((await restarted.get(body.searchId))?.status).toBe('RUNNING');

    clock.advance(config.staleJobMs + 1);
    const seen = await restarted.get(body.searchId);

    expect(seen).toMatchObject({ status: 'SEARCH_INCOMPLETE', reason: 'INTERRUPTED', surveyorsChecked: 1 });
    expect(seen?.status).not.toBe('NOT_FOUND');
    await service.shutdown();
  });

  it('lets a new search take over from a dead one and reuse its cached progress', async () => {
    const { gov, service, instance, clock, config } = createWorld();
    gov.seed(THREE).once('VINODBK', replies.hang());
    const dead = await service.create(input(TARGET));
    while (gov.callsFor('VINODBK').length === 0) await new Promise((r) => setImmediate(r));
    await service.shutdown();
    clock.advance(config.staleJobMs + 1);

    const restarted = instance();
    const fresh = await restarted.create(input(TARGET));
    await restarted.whenIdle();

    expect(fresh.body.searchId).not.toBe(dead.body.searchId);
    expect(await restarted.get(fresh.body.searchId)).toMatchObject({ status: 'FOUND', cacheHits: 2, requestsMade: 1 });
  });

  it('marks running searches as interrupted on graceful shutdown', async () => {
    const { gov, service } = createWorld();
    gov.seed(THREE).forever('ALPHA', replies.hang());
    const { body } = await service.create(input(TARGET));
    while (gov.callsFor('ALPHA').length === 0) await new Promise((r) => setImmediate(r));

    await service.shutdown();

    expect(await service.get(body.searchId)).toMatchObject({ status: 'SEARCH_INCOMPLETE', reason: 'INTERRUPTED' });
    await expect(service.create(input('12345678'))).rejects.toMatchObject({ status: 503 });
  });

  it('is SEARCH_INCOMPLETE when Redis fails part-way through', async () => {
    const { gov, service, store } = createWorld();
    gov.seed(THREE);
    gov.forever('VINODBK', () => {
      store.failWith = new Error('redis down');
      return doubleEncoded([]);
    });
    const { body } = await service.create(input('99999999999999'));
    await service.whenIdle();
    store.failWith = null;

    const seen = await service.get(body.searchId);
    expect(seen?.status).not.toBe('NOT_FOUND');
    expect(seen?.status).not.toBe('FOUND');
  });
});

describe('concurrent searches and global rate limiting', () => {
  const BIG = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`S${i}`, [`200000000${i}`]]));

  it('never overlaps outbound requests and keeps the minimum gap, across instances', async () => {
    const { gov, service, instance, config } = createWorld();
    gov.seed(BIG);
    const second = instance();
    const third = instance();

    const started = await Promise.all([
      service.create(input('2000000005')),
      second.create(input('2000000003')),
      third.create(input('99999999999999')),
      second.create(input('2000000001', { fromDate: '2026-03-01' })),
    ]);
    await Promise.all([service.whenIdle(), second.whenIdle(), third.whenIdle()]);

    expect(gov.maxConcurrent).toBe(1);
    const starts = gov.calls.map((c) => c.at);
    for (let i = 1; i < starts.length; i += 1) {
      expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(config.minRequestIntervalMs);
    }

    const statuses = await Promise.all(started.map((s) => service.get(s.body.searchId)));
    expect(statuses.map((s) => s?.status)).toEqual(['FOUND', 'FOUND', 'NOT_FOUND', 'FOUND']);
    expect(statuses[0]?.result?.surveyor).toBe('S5');
    // Searches sharing filters share upstream responses: each surveyor was fetched once per filter set.
    expect(gov.calls.filter((c) => c.payload.FromDate === '2026-02-02')).toHaveLength(7);
  });

  it('attaches an identical in-flight search instead of starting a second one', async () => {
    const { gov, service, instance } = createWorld();
    gov.seed(BIG);
    const second = instance();

    const a = await service.create(input('2000000004'));
    const b = await second.create(input('2000000004'));
    await service.whenIdle();

    expect(b.httpStatus).toBe(202);
    expect(b.body).toMatchObject({ searchId: a.body.searchId, deduplicated: true });
    expect(gov.calls).toHaveLength(6);
  });

  it('refuses new work beyond the per-instance limit', async () => {
    const { gov, service } = createWorld({ maxActiveSearches: 1 });
    gov.seed(BIG);
    await service.create(input('2000000004'));

    await expect(service.create(input('2000000005'))).rejects.toMatchObject({ status: 503, code: 'SERVER_BUSY' });
    await service.whenIdle();
  });

  it('recovers when a crashed process left the global lock behind', async () => {
    const { gov, search, store } = createWorld();
    gov.seed(THREE);
    await store.set(keys.dispatchLock, 'dead-process-token', { ttlMs: 21_000 });

    const result = await search(TARGET);

    expect(result.status).toBe('FOUND');
    expect(result.elapsedMs).toBeGreaterThanOrEqual(21_000);
  });

  it('gives up as incomplete rather than queueing forever behind a held lock', async () => {
    const { gov, search, store } = createWorld({ maxDispatchWaitMs: 5000 });
    gov.seed(THREE);
    await store.set(keys.dispatchLock, 'someone-else');

    expect(await search(TARGET)).toMatchObject({ status: 'SEARCH_INCOMPLETE', reason: 'DISPATCH_BUSY', requestsMade: 0 });
  });
});

describe('circuit breaker', () => {
  it('opens after repeated failures and pauses all dispatch', async () => {
    const { gov, search } = createWorld({ circuitFailureThreshold: 3, maxBlockWaitMs: 1000 });
    gov.seed(THREE).forever('surveyors', replies.status(502));

    expect(await search(TARGET)).toMatchObject({ status: 'SEARCH_INCOMPLETE', reason: 'UPSTREAM_UNAVAILABLE' });
    expect(gov.calls).toHaveLength(3);

    expect(await search('99999999999999')).toMatchObject({ status: 'SEARCH_INCOMPLETE', reason: 'CIRCUIT_OPEN', requestsMade: 0 });
    expect(gov.calls).toHaveLength(3);
  });

  it('closes again after the cooldown once a request succeeds', async () => {
    const { gov, search, clock, config, store } = createWorld({ circuitFailureThreshold: 3 });
    gov.seed(THREE).once('surveyors', replies.status(500), replies.networkError(), replies.status(503));
    await search(TARGET);

    clock.advance(config.circuitOpenMs + 1);
    expect((await search(TARGET)).status).toBe('FOUND');
    expect(await store.get(keys.dispatchFailures)).toBeNull();
  });

  it('does not count validation failures or 429s as breaker failures', async () => {
    const { gov, search, store } = createWorld({ circuitFailureThreshold: 2 });
    gov.seed(THREE).forever('ALPHA', replies.body('garbage'));
    await search(TARGET);
    expect(await store.get(keys.dispatchBlock)).toBeNull();
  });
});

describe('serverless hosting', () => {
  it('hands each running search to the host keep-alive hook', async () => {
    const { clock, store, gov, config } = createWorld();
    gov.seed(THREE);
    const kept: Promise<unknown>[] = [];
    const { service } = buildServices({
      config, store, clock, fetchImpl: gov.fetch, logger: silentLogger,
      keepAlive: (work) => kept.push(work),
    });

    const { body } = await service.create(input(TARGET));
    expect(kept).toHaveLength(1);

    // The promise given to the host settles only once the final state is saved.
    await kept[0];
    expect((await service.get(body.searchId))?.status).toBe('FOUND');
  });

  it('ends a search cleanly as SEARCH_INCOMPLETE when the time limit is reached', async () => {
    const { gov, service, search } = createWorld({ maxSearchDurationMs: 40 });
    gov.seed(THREE).forever('VINODBK', replies.hang());

    const result = await search('99999999999999');

    expect(result).toMatchObject({ status: 'SEARCH_INCOMPLETE', reason: 'INTERRUPTED', surveyorsChecked: 1 });
    // The process is still healthy and accepts the follow-up search.
    await expect(service.create(input('12345678'))).resolves.toMatchObject({ httpStatus: 202 });
    await service.shutdown();
  });
});
