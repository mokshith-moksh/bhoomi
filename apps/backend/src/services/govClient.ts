import type { SearchFilters } from '@bhoomojini/shared';
import {
  extractRecords,
  extractSurveyors,
  InvalidUpstreamResponse,
  parseRowArray,
  type RecordList,
  type SurveyorList,
} from '../validators/upstream';

/**
 * The only two URLs this service is ever allowed to call. They are constants: no part of any
 * URL is built from request input, so the backend cannot be used to fetch arbitrary addresses.
 */
export const GOV_ENDPOINTS = {
  surveyors:
    'https://bhoomojini.karnataka.gov.in/SERVICE30/dailywise_report/TalukapendenceData1',
  records: 'https://bhoomojini.karnataka.gov.in/SERVICE30/dailywise_report/get_surveyorData',
} as const;

const MAX_BODY_BYTES = 20 * 1024 * 1024;

export type AttemptOutcome<T> =
  | { kind: 'ok'; value: T }
  /** HTTP 429. retryAfterMs is null when the server gave no usable Retry-After. */
  | { kind: 'rate_limited'; retryAfterMs: number | null }
  /** Network failure, timeout or HTTP 5xx: retryable and counted by the circuit breaker. */
  | { kind: 'transient'; cause: 'network' | 'timeout' | 'http_5xx'; detail: string }
  /** 2xx with a body that failed validation: retryable. */
  | { kind: 'invalid'; detail: string }
  /** Any other HTTP status: not retried. */
  | { kind: 'rejected'; status: number };

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export function parseRetryAfter(header: string | null, nowMs: number): number | null {
  if (!header) return null;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - nowMs);
}

/**
 * Node's fetch reports every connection problem as a bare "TypeError: fetch failed" and puts the
 * real reason (ENOTFOUND, ECONNRESET, UND_ERR_CONNECT_TIMEOUT, a certificate error...) on
 * `cause.code`. Only that short code is surfaced, never the message.
 */
function networkErrorCode(err: unknown): string | null {
  const cause = (err as { cause?: { code?: unknown; errors?: Array<{ code?: unknown }> } } | null)?.cause;
  const code = cause?.code ?? cause?.errors?.[0]?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{3,60}$/.test(code) ? code : null;
}

export class GovClient {
  constructor(
    private readonly fetchImpl: FetchLike,
    private readonly timeoutMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  fetchSurveyors(filters: SearchFilters, signal: AbortSignal): Promise<AttemptOutcome<SurveyorList>> {
    // Endpoint A is observed to take the codes as strings.
    const payload = {
      Districtcode: filters.districtCode,
      talukacode: filters.talukCode,
      FromDate: filters.fromDate,
      ToDate: filters.toDate,
    };
    return this.post('surveyors', payload, signal, (rows) => extractSurveyors(rows, filters.talukCode));
  }

  fetchRecords(
    filters: SearchFilters,
    surname: string,
    signal: AbortSignal,
  ): Promise<AttemptOutcome<RecordList>> {
    // Endpoint B is observed to take the codes as numbers.
    const payload = {
      Districtcode: Number(filters.districtCode),
      talukacode: Number(filters.talukCode),
      FromDate: filters.fromDate,
      ToDate: filters.toDate,
      Surname: surname,
    };
    return this.post('records', payload, signal, extractRecords);
  }

  private async post<T>(
    endpoint: keyof typeof GOV_ENDPOINTS,
    payload: Record<string, unknown>,
    signal: AbortSignal,
    extract: (rows: Record<string, unknown>[]) => T,
  ): Promise<AttemptOutcome<T>> {
    signal.throwIfAborted();
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(GOV_ENDPOINTS[endpoint], {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.any([signal, timeout.signal]),
      });

      if (response.status === 429) {
        await response.body?.cancel().catch(() => {});
        return {
          kind: 'rate_limited',
          retryAfterMs: parseRetryAfter(response.headers.get('retry-after'), this.now()),
        };
      }
      if (response.status >= 500) {
        await response.body?.cancel().catch(() => {});
        return { kind: 'transient', cause: 'http_5xx', detail: `HTTP ${response.status}` };
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return { kind: 'rejected', status: response.status };
      }

      const declared = Number(response.headers.get('content-length') ?? 0);
      if (declared > MAX_BODY_BYTES) return { kind: 'invalid', detail: 'response too large' };
      const body = await response.text();
      if (body.length > MAX_BODY_BYTES) return { kind: 'invalid', detail: 'response too large' };
      return { kind: 'ok', value: extract(parseRowArray(body)) };
    } catch (err) {
      // A cancelled or interrupted search must surface as such, not as an upstream failure.
      if (signal.aborted) throw signal.reason;
      if (err instanceof InvalidUpstreamResponse) return { kind: 'invalid', detail: err.message };
      if (timeout.signal.aborted) {
        return { kind: 'transient', cause: 'timeout', detail: `no response within ${this.timeoutMs} ms` };
      }
      const name = err instanceof Error ? err.name : 'Error';
      if (name === 'TimeoutError') return { kind: 'transient', cause: 'timeout', detail: 'timed out' };
      return { kind: 'transient', cause: 'network', detail: networkErrorCode(err) ?? name };
    } finally {
      clearTimeout(timer);
    }
  }
}
