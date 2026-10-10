import { z } from 'zod';

const int = (def: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(def);

const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(10000, 1, 65535),
  FRONTEND_ORIGIN: z.string().default('http://localhost:5173'),
  UPSTASH_REDIS_REST_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https$/ }).optional()),
  UPSTASH_REDIS_REST_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  HTTP_TIMEOUT_MS: int(15000, 1000, 60000),
  MIN_REQUEST_INTERVAL_MS: int(1000, 250, 60000),
  MAX_REQUESTS_PER_SEARCH: int(60, 1, 500),
  MAX_RETRIES: int(2, 0, 5),
  CACHE_TTL_SECONDS: int(300, 1, 86400),
  JOB_TTL_SECONDS: int(86400, 60, 604800),
  STALE_JOB_MS: int(90000, 10000, 3600000),
  MAX_ACTIVE_SEARCHES: int(5, 1, 100),
  CIRCUIT_FAILURE_THRESHOLD: int(5, 1, 100),
  CIRCUIT_OPEN_MS: int(30000, 1000, 600000),
  MAX_BLOCK_WAIT_MS: int(60000, 0, 600000),
  MAX_DISPATCH_WAIT_MS: int(120000, 1000, 900000),
  MAX_SEARCH_DURATION_MS: int(0, 0, 3600000),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  frontendOrigins: string[];
  upstash: { url: string; token: string } | null;
  httpTimeoutMs: number;
  minRequestIntervalMs: number;
  maxRequestsPerSearch: number;
  maxRetries: number;
  cacheTtlSeconds: number;
  jobTtlSeconds: number;
  staleJobMs: number;
  /** How often a running search refreshes its heartbeat and checks for cancellation. 0 disables the timer. */
  heartbeatIntervalMs: number;
  maxActiveSearches: number;
  circuitFailureThreshold: number;
  circuitOpenMs: number;
  /** Longest cooldown a search will wait out before giving up as SEARCH_INCOMPLETE. */
  maxBlockWaitMs: number;
  /** Longest a search will wait for its turn on the global dispatcher. */
  maxDispatchWaitMs: number;
  /** Cooldown applied after HTTP 429 when the server sends no usable Retry-After. */
  defaultRetryAfterMs: number;
  backoffBaseMs: number;
  /**
   * Hard limit on how long one search may run; 0 means no limit. Needed on hosts that stop the
   * process after a fixed time (serverless functions), so the search can end cleanly first.
   */
  maxSearchDurationMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration - ${problems}`);
  }
  const e = parsed.data;

  const frontendOrigins = e.FRONTEND_ORIGIN.split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  for (const origin of frontendOrigins) {
    if (origin === '*' || !/^https?:\/\/[^/]+$/.test(origin)) {
      throw new Error(
        'FRONTEND_ORIGIN must be one or more exact origins such as https://example.vercel.app (no wildcard, no path)',
      );
    }
    if (e.NODE_ENV === 'production' && !origin.startsWith('https://')) {
      throw new Error('FRONTEND_ORIGIN must use https:// in production');
    }
  }

  const hasUrl = Boolean(e.UPSTASH_REDIS_REST_URL);
  const hasToken = Boolean(e.UPSTASH_REDIS_REST_TOKEN);
  if (hasUrl !== hasToken) {
    throw new Error('UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be set together');
  }
  if (e.NODE_ENV === 'production' && !hasUrl) {
    throw new Error(
      'UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are required in production (use the REST URL, not the rediss:// URL)',
    );
  }

  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    frontendOrigins,
    upstash: hasUrl ? { url: e.UPSTASH_REDIS_REST_URL!, token: e.UPSTASH_REDIS_REST_TOKEN! } : null,
    httpTimeoutMs: e.HTTP_TIMEOUT_MS,
    minRequestIntervalMs: e.MIN_REQUEST_INTERVAL_MS,
    maxRequestsPerSearch: e.MAX_REQUESTS_PER_SEARCH,
    maxRetries: e.MAX_RETRIES,
    cacheTtlSeconds: e.CACHE_TTL_SECONDS,
    jobTtlSeconds: e.JOB_TTL_SECONDS,
    staleJobMs: e.STALE_JOB_MS,
    heartbeatIntervalMs: 5000,
    maxActiveSearches: e.MAX_ACTIVE_SEARCHES,
    circuitFailureThreshold: e.CIRCUIT_FAILURE_THRESHOLD,
    circuitOpenMs: e.CIRCUIT_OPEN_MS,
    maxBlockWaitMs: e.MAX_BLOCK_WAIT_MS,
    maxDispatchWaitMs: e.MAX_DISPATCH_WAIT_MS,
    defaultRetryAfterMs: 30000,
    backoffBaseMs: 1000,
    maxSearchDurationMs: e.MAX_SEARCH_DURATION_MS,
  };
}
