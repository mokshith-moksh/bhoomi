import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { GOV_ENDPOINTS, GovClient, parseRetryAfter } from '../src/services/govClient';
import { extractRecords, extractSurveyors, parseRowArray } from '../src/validators/upstream';
import { FILTERS } from './harness';

describe('upstream parsing', () => {
  it('unwraps the double-encoded array', () => {
    expect(parseRowArray(JSON.stringify(JSON.stringify([{ a: 1 }])))).toEqual([{ a: 1 }]);
    expect(parseRowArray('[]')).toEqual([]);
    expect(parseRowArray('"[]"')).toEqual([]);
  });

  it('keeps surveyor names exactly as sent, including padding', () => {
    const rows = [
      { Sur_name: 'ULLASAMJ ', TalukCode: 6 },
      { Sur_name: 'ULLASAMJ ', TalukCode: '6' },
      { Sur_name: 'NOCODE' },
      { Sur_name: '', TalukCode: 6 },
      { Sur_name: 'OTHER', TalukCode: 7 },
    ];
    expect(extractSurveyors(rows, '6')).toEqual({ names: ['ULLASAMJ ', 'NOCODE'], skipped: 1 });
  });

  it('keeps application numbers as strings and tolerates extra or missing fields', () => {
    const { records, skipped } = extractRecords([
      { Appl_no: ' 0023060226995752 ', Sur_name: 'A', Unexpected: { nested: true } },
      { Appl_no: 23060226995752 },
      { Appl_no: 1e30 },
      { Appl_no: null },
      {},
    ]);
    expect(records.map((r) => r.applNo)).toEqual(['0023060226995752', '23060226995752']);
    expect(records[1]).toMatchObject({ surName: null, applType: null, allotedDate: null });
    expect(skipped).toBe(3);
  });
});

describe('Retry-After parsing', () => {
  it('understands seconds and HTTP dates', () => {
    const now = Date.UTC(2026, 6, 1, 0, 0, 0);
    expect(parseRetryAfter('120', now)).toBe(120_000);
    expect(parseRetryAfter('Wed, 01 Jul 2026 00:00:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfter('Wed, 01 Jul 2020 00:00:30 GMT', now)).toBe(0);
    expect(parseRetryAfter('soon', now)).toBeNull();
    expect(parseRetryAfter(null, now)).toBeNull();
  });
});

describe('outbound allow-list', () => {
  it('only ever requests the two fixed government URLs, and refuses redirects', async () => {
    const seen: Array<{ url: string; redirect?: string }> = [];
    const client = new GovClient(async (url, init) => {
      seen.push({ url, redirect: init.redirect });
      return new Response('"[]"');
    }, 1000);
    const signal = new AbortController().signal;

    await client.fetchSurveyors(FILTERS, signal);
    await client.fetchRecords(FILTERS, 'https://evil.example/?x=', signal);

    expect(seen).toEqual([
      { url: GOV_ENDPOINTS.surveyors, redirect: 'error' },
      { url: GOV_ENDPOINTS.records, redirect: 'error' },
    ]);
    expect(Object.values(GOV_ENDPOINTS).every((u) => u.startsWith('https://bhoomojini.karnataka.gov.in/'))).toBe(true);
  });
});

describe('configuration', () => {
  const prod = {
    NODE_ENV: 'production',
    FRONTEND_ORIGIN: 'https://app.example.com',
    UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
    UPSTASH_REDIS_REST_TOKEN: 'token',
  };

  it('applies the documented defaults', () => {
    expect(loadConfig(prod)).toMatchObject({
      port: 10000,
      httpTimeoutMs: 15000,
      minRequestIntervalMs: 1000,
      maxRequestsPerSearch: 60,
      maxRetries: 2,
      cacheTtlSeconds: 300,
      frontendOrigins: ['https://app.example.com'],
    });
  });

  it('requires Upstash REST credentials in production', () => {
    expect(() => loadConfig({ ...prod, UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '' })).toThrow(/required in production/);
    expect(() => loadConfig({ ...prod, UPSTASH_REDIS_REST_URL: 'rediss://default:pw@example.upstash.io:6379' })).toThrow();
  });

  it('refuses wildcard, path-bearing or plain-http production origins', () => {
    expect(() => loadConfig({ ...prod, FRONTEND_ORIGIN: '*' })).toThrow();
    expect(() => loadConfig({ ...prod, FRONTEND_ORIGIN: 'https://app.example.com/app' })).toThrow();
    expect(() => loadConfig({ ...prod, FRONTEND_ORIGIN: 'http://app.example.com' })).toThrow(/https/);
    expect(loadConfig({ ...prod, FRONTEND_ORIGIN: 'https://a.example.com/, https://b.example.com' }).frontendOrigins).toEqual([
      'https://a.example.com',
      'https://b.example.com',
    ]);
  });

  it('falls back to the in-memory store only outside production', () => {
    expect(loadConfig({ NODE_ENV: 'development' }).upstash).toBeNull();
  });
});
