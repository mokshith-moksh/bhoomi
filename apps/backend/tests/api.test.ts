import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { silentLogger } from '../src/logger';
import { createWorld, FILTERS, replies } from './harness';

const ORIGIN = 'https://lookup.example.com';
const TARGET = '23060226995752';

function createApi(rateLimits?: { create: number; read: number }) {
  const world = createWorld();
  world.gov.seed({ ALPHA: ['23060200000001'], VINODBK: [TARGET] });
  const app = createApp({
    frontendOrigins: [ORIGIN],
    service: world.service,
    store: world.store,
    logger: silentLogger,
    rateLimits,
  });
  return { ...world, app };
}

const body = (extra: Record<string, unknown> = {}) => ({ applicationNumber: TARGET, ...FILTERS, ...extra });

describe('POST /api/searches', () => {
  it('accepts a search with 202 and exposes progress then the result', async () => {
    const { app, service } = createApi();

    const created = await request(app).post('/api/searches').send(body());
    expect(created.status).toBe(202);
    expect(created.body).toMatchObject({ status: 'QUEUED', message: 'Search queued successfully' });
    expect(created.body.searchId).toMatch(/^[0-9a-f-]{36}$/);

    await service.whenIdle();
    const final = await request(app).get(`/api/searches/${created.body.searchId}`);

    expect(final.status).toBe(200);
    expect(final.headers['cache-control']).toBe('no-store');
    expect(final.body).toMatchObject({
      searchId: created.body.searchId,
      status: 'FOUND',
      surveyorsChecked: 2,
      totalSurveyors: 2,
      requestsMade: 3,
      result: { applicationNumber: TARGET, surveyor: 'VINODBK', applicationType: 'TR' },
    });
  });

  it('returns 200 with the cached result for a repeated search', async () => {
    const { app, service } = createApi();
    await request(app).post('/api/searches').send(body());
    await service.whenIdle();

    const repeat = await request(app).post('/api/searches').send(body());

    expect(repeat.status).toBe(200);
    expect(repeat.body).toMatchObject({ status: 'FOUND', cached: true });
  });

  it('normalises equivalent codes so they share one search', async () => {
    const { app, service } = createApi();
    const first = await request(app).post('/api/searches').send(body());
    await service.whenIdle();
    const second = await request(app).post('/api/searches').send(body({ talukCode: '06', districtCode: '023' }));
    expect(second.body).toMatchObject({ cached: true, searchId: first.body.searchId });
  });

  it.each([
    ['a numeric application number', { applicationNumber: 23060226995752 }, 'applicationNumber'],
    ['an empty application number', { applicationNumber: '  ' }, 'applicationNumber'],
    ['an application number with symbols', { applicationNumber: '2306/0226;DROP' }, 'applicationNumber'],
    ['a non-numeric district code', { districtCode: 'abc' }, 'districtCode'],
    ['a numeric (non-string) taluk code', { talukCode: 6 }, 'talukCode'],
    ['an impossible date', { fromDate: '2026-02-30' }, 'fromDate'],
    ['a wrongly formatted date', { toDate: '08/07/2026' }, 'toDate'],
    ['a reversed date range', { fromDate: '2026-07-09', toDate: '2026-07-08' }, 'toDate'],
    ['an unexpected extra field', { url: 'https://evil.example' }, 'body'],
  ])('rejects %s with 400', async (_label, extra, field) => {
    const { app, gov } = createApi();

    const res = await request(app).post('/api/searches').send(body(extra));

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.map((d: { field: string }) => d.field)).toContain(field);
    expect(gov.calls).toHaveLength(0);
  });

  it('rejects malformed JSON and oversized bodies without leaking details', async () => {
    const { app } = createApi();

    const bad = await request(app).post('/api/searches').set('Content-Type', 'application/json').send('{oops');
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON' } });

    const huge = await request(app).post('/api/searches').send(body({ applicationNumber: 'x'.repeat(20_000) }));
    expect(huge.status).toBe(413);
    expect(JSON.stringify(huge.body)).not.toMatch(/stack|node_modules/);
  });

  it('rate limits search creation per client', async () => {
    const { app } = createApi({ create: 2, read: 100 });
    await request(app).post('/api/searches').send(body({ applicationNumber: '11111111' }));
    await request(app).post('/api/searches').send(body({ applicationNumber: '22222222' }));

    const third = await request(app).post('/api/searches').send(body({ applicationNumber: '33333333' }));

    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('TOO_MANY_REQUESTS');
  });
});

describe('GET /api/searches/:id and cancel', () => {
  it('returns 404 for an unknown id and 400 for a malformed one', async () => {
    const { app } = createApi();
    const missing = await request(app).get('/api/searches/00000000-0000-4000-8000-000000000000');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('SEARCH_NOT_FOUND');

    expect((await request(app).get('/api/searches/not-a-uuid')).status).toBe(400);
    expect((await request(app).post('/api/searches/..%2F..%2Fetc/cancel')).status).toBe(400);
  });

  it('cancels a running search', async () => {
    const { app, gov, service } = createApi();
    gov.forever('ALPHA', replies.hang());
    const created = await request(app).post('/api/searches').send(body());
    while (gov.callsFor('ALPHA').length === 0) await new Promise((r) => setImmediate(r));

    const cancel = await request(app).post(`/api/searches/${created.body.searchId}/cancel`);
    expect(cancel.status).toBe(202);
    await service.whenIdle();

    const final = await request(app).get(`/api/searches/${created.body.searchId}`);
    expect(final.body.status).toBe('CANCELLED');
    expect((await request(app).post(`/api/searches/${created.body.searchId}/cancel`)).status).toBe(200);
  });
});

describe('health, readiness and CORS', () => {
  it('reports liveness without touching Redis', async () => {
    const { app, store } = createApi();
    store.failWith = new Error('redis down');
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('reports readiness from the Redis check and hides the cause of a failure', async () => {
    const { app, store } = createApi();
    expect((await request(app).get('/api/ready')).body).toEqual({ status: 'ready', checks: { redis: 'ok' } });

    store.failWith = new Error('WRONGPASS secret-token-value');
    const down = await request(app).get('/api/ready');
    expect(down.status).toBe(503);
    expect(JSON.stringify(down.body)).not.toContain('secret-token-value');
  });

  it('returns a safe 500 when Redis fails during a request', async () => {
    const { app, store } = createApi();
    store.failWith = new Error('connect ECONNREFUSED https://secret-host.upstash.io');
    const res = await request(app).post('/api/searches').send(body());
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' } });
  });

  it('allows the configured frontend origin only', async () => {
    const { app } = createApi();

    const allowed = await request(app).options('/api/searches').set('Origin', ORIGIN).set('Access-Control-Request-Method', 'POST');
    expect(allowed.headers['access-control-allow-origin']).toBe(ORIGIN);

    const foreign = await request(app).post('/api/searches').set('Origin', 'https://evil.example').send(body());
    expect(foreign.status).toBe(403);
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('returns JSON 404 for unknown routes and exposes no proxy endpoint', async () => {
    const { app } = createApi();
    for (const path of ['/', '/api/proxy?url=https://example.com', '/api/fetch']) {
      const res = await request(app).get(path);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
  });
});
