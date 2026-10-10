import type { CreateSearchInput, SearchStatusResponse } from '@bhoomojini/shared';
import type { Clock } from '../src/clock';
import { loadConfig, type AppConfig } from '../src/config';
import { buildServices } from '../src/container';
import { silentLogger } from '../src/logger';
import { MemoryStore } from '../src/redis/memoryStore';
import { GOV_ENDPOINTS, type FetchLike } from '../src/services/govClient';

/** Time only moves when something sleeps, so tests are instant and deterministic. */
export class VirtualClock implements Clock {
  private t = Date.UTC(2026, 6, 1);
  now() {
    return this.t;
  }
  random() {
    return 0.5;
  }
  advance(ms: number) {
    this.t += ms;
  }
  async sleep(ms: number, signal?: AbortSignal) {
    if (signal?.aborted) throw signal.reason;
    this.t += Math.max(0, ms);
    await new Promise((resolve) => setImmediate(resolve));
    if (signal?.aborted) throw signal.reason;
  }
}

type Row = Record<string, unknown>;
type Reply = () => Response | Promise<Response>;

export interface GovCall {
  endpoint: 'surveyors' | 'records';
  payload: Record<string, unknown>;
  at: number;
}

/** The government service's wire format: a JSON string that contains the JSON array. */
export const doubleEncoded = (rows: unknown, init?: ResponseInit) =>
  new Response(JSON.stringify(JSON.stringify(rows)), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    ...init,
  });

export const surveyorRow = (name: unknown, talukCode: unknown = 6): Row => ({
  Serial_No: 0,
  TalukCode: talukCode,
  DistrictName: 'ಹಾಸನ',
  districtcode: 23,
  TalukName: 'ಅರಕಲಗೂಡು',
  Sur_name: name,
  Count: 1,
  Appl_no: null,
});

export const recordRow = (surname: string, applNo: unknown, extra: Row = {}): Row => ({
  Sur_name: surname,
  Appl_no: applNo,
  Appl_type: 'TR',
  Alloted_date: '25/06/2026',
  DateofSurvey: '06/07/2026',
  DistrictName: 'ಹಾಸನ',
  TalukName: 'ಅರಕಲಗೂಡು',
  TalukCode: 0,
  ...extra,
});

/** Mocked government service. No test ever touches the real one. */
export class FakeGov {
  calls: GovCall[] = [];
  maxConcurrent = 0;
  private concurrent = 0;
  surveyorRows: Row[] = [];
  records = new Map<string, Row[]>();
  /** One-shot replies consumed before the default behaviour, keyed by endpoint or surname. */
  private scripted = new Map<string, Reply[]>();
  /** Permanent replies that replace the default behaviour. */
  private always = new Map<string, Reply>();

  constructor(private readonly clock: Clock) {}

  /** `surveyors` maps a surname to the application numbers allotted to it. */
  seed(surveyors: Record<string, string[]>) {
    this.surveyorRows = Object.keys(surveyors).map((name) => surveyorRow(name));
    for (const [name, numbers] of Object.entries(surveyors)) {
      this.records.set(name, numbers.map((n) => recordRow(name, n)));
    }
    return this;
  }

  once(key: 'surveyors' | (string & {}), ...replies: Reply[]) {
    this.scripted.set(key, [...(this.scripted.get(key) ?? []), ...replies]);
    return this;
  }

  forever(key: 'surveyors' | (string & {}), reply: Reply) {
    this.always.set(key, reply);
    return this;
  }

  callsFor(surname: string) {
    return this.calls.filter((c) => c.endpoint === 'records' && c.payload.Surname === surname);
  }

  readonly fetch: FetchLike = async (url, init) => {
    const endpoint = url === GOV_ENDPOINTS.surveyors ? 'surveyors' : url === GOV_ENDPOINTS.records ? 'records' : null;
    if (!endpoint) throw new Error(`Request to a URL outside the allow-list: ${url}`);
    const payload = JSON.parse(String(init.body)) as Record<string, unknown>;
    this.calls.push({ endpoint, payload, at: this.clock.now() });
    this.concurrent += 1;
    this.maxConcurrent = Math.max(this.maxConcurrent, this.concurrent);
    try {
      await new Promise((resolve) => setImmediate(resolve));
      const key = endpoint === 'surveyors' ? 'surveyors' : String(payload.Surname);
      const reply = this.scripted.get(key)?.shift() ?? this.always.get(key);
      if (reply) {
        return await Promise.race([
          Promise.resolve(reply()),
          new Promise<never>((_, reject) => {
            if (init.signal?.aborted) reject(init.signal.reason);
            init.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
          }),
        ]);
      }
      if (endpoint === 'surveyors') return doubleEncoded(this.surveyorRows);
      return doubleEncoded(this.records.get(String(payload.Surname)) ?? []);
    } finally {
      this.concurrent -= 1;
    }
  };
}

export const replies = {
  status: (status: number, headers: Record<string, string> = {}) => () =>
    new Response('upstream error', { status, headers }),
  body: (body: string) => () => new Response(body, { status: 200 }),
  networkError: () => () => {
    throw new TypeError('fetch failed');
  },
  /** Never answers; ends only when the request is aborted. */
  hang: () => () => new Promise<Response>(() => {}),
};

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return { ...loadConfig({ NODE_ENV: 'test' }), heartbeatIntervalMs: 0, ...overrides };
}

export const FILTERS = { districtCode: '23', talukCode: '6', fromDate: '2026-02-02', toDate: '2026-07-08' };
export const input = (applicationNumber: string, extra: Partial<CreateSearchInput> = {}): CreateSearchInput => ({
  applicationNumber,
  ...FILTERS,
  ...extra,
});

export function createWorld(overrides: Partial<AppConfig> = {}) {
  const clock = new VirtualClock();
  const store = new MemoryStore(clock);
  const gov = new FakeGov(clock);
  const config = testConfig(overrides);
  /** Each call models one server instance; all of them share the same Redis and upstream. */
  const instance = () => buildServices({ config, store, clock, fetchImpl: gov.fetch, logger: silentLogger }).service;
  const service = instance();

  /** Starts a search and waits for it to reach a terminal state. */
  const search = async (applicationNumber: string, on = service): Promise<SearchStatusResponse> => {
    const { body } = await on.create(input(applicationNumber));
    await on.whenIdle();
    return (await on.get(body.searchId))!;
  };

  return { clock, store, gov, config, service, instance, search };
}
