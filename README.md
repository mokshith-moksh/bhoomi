# Bhoomojini Surveyor Lookup

Find the surveyor a Karnataka Bhoomojini application was allotted to.

The government site has no "search by application number". This app does it the only way that works: it fetches the list of surveyors for a district, taluk and date range, then reads each surveyor's application records one at a time until it finds an exact match.

Every search ends in exactly one of these states, and they are never confused:

| Status | Meaning |
| --- | --- |
| `FOUND` | An application record with exactly this number exists. The surveyor is reported. |
| `NOT_FOUND` | **Every** surveyor was retrieved and checked; none has this number. |
| `SEARCH_INCOMPLETE` | Not every surveyor could be checked. This is *not* a "not found". A `reason` says why. |
| `CANCELLED` | The user stopped the search. |

`QUEUED` and `RUNNING` are the two in-progress states.

## Contents

- [Architecture](#architecture)
- [Run locally](#run-locally)
- [Deploy](#deploy)
- [API reference](#api-reference)
- [How a search works](#how-a-search-works)
- [Rate limiting and safeguards](#rate-limiting-and-safeguards)
- [Redis keys](#redis-keys)
- [Security](#security)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [Future: migrating to BullMQ](#future-migrating-to-bullmq)

## Architecture

```
Browser ──HTTPS──▶ Frontend (Vercel, static React)
   │
   └──HTTPS JSON──▶ Backend (Render, Express) ──REST──▶ Upstash Redis
                        │
                        └──HTTPS──▶ bhoomojini.karnataka.gov.in (2 fixed URLs)
```

Two separate applications in one Turborepo:

```
bhoomojini-lookup/
├── apps/
│   ├── frontend/        React + TypeScript + Vite + Tailwind   → Vercel
│   └── backend/         Node + Express + TypeScript + Zod      → Render
├── packages/
│   └── shared/          Types and Zod schemas used by both (compiled into each app at build time)
├── turbo.json           Task pipeline (build, typecheck, test)
├── render.yaml          Render Blueprint for the backend
└── package.json         npm workspaces
```

- The frontend talks only to the backend. It holds no secrets and never calls the government service.
- The backend is the only thing that calls the government service and Redis.
- `packages/shared` is TypeScript source. Vite bundles it into the frontend and tsup bundles it into `apps/backend/dist/server.js`, so neither deployed app needs the other's files at runtime.

Backend layout (`apps/backend/src`):

| Path | Responsibility |
| --- | --- |
| `routes/` | HTTP routes: searches, health, readiness |
| `services/govClient.ts` | The two fixed government URLs; response classification |
| `services/upstreamService.ts` | Cache-first access, retries, per-search request budget |
| `services/searchService.ts` | Create / get / cancel, job state, de-duplication, orphan detection |
| `queue/dispatcher.ts` | Global, Redis-coordinated gate for all outbound requests |
| `queue/searchRunner.ts` | The search algorithm |
| `redis/` | Store interface, Upstash REST implementation, in-memory implementation, key names |
| `validators/` | Validation of upstream responses and incoming requests |
| `middleware/` | CORS, per-IP rate limit, error handling |

## Run locally

Requirements: Node.js 20.11 or newer (22 recommended) and npm.

```bash
npm install
```

```bash
cp apps/backend/.env.example apps/backend/.env
```

```bash
cp apps/frontend/.env.example apps/frontend/.env.local
```

Start both apps (backend on `http://localhost:10000`, frontend on `http://localhost:5173`):

```bash
npm run dev
```

Or one at a time with `npm run dev:backend` and `npm run dev:frontend`.

You do **not** need Upstash for local development. With `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` left empty, the backend uses a built-in in-memory store and logs a warning. To test against real Redis locally, paste your Upstash REST URL and token into `apps/backend/.env`.

Other commands, all run from the repository root:

| Command | What it does |
| --- | --- |
| `npm run build` | Production builds of both apps |
| `npm run build:backend` / `npm run build:frontend` | Build one app |
| `npm run typecheck` | TypeScript checks everywhere |
| `npm test` | Unit and integration tests (Vitest) |
| `npm run test:e2e` | Browser tests (Playwright). First run: `npx playwright install chromium` |
| `npm run check` | Typecheck + tests + builds |

## Deploy

Push this folder to a Git repository (GitHub, GitLab or Bitbucket) first. Deploy in this order: Upstash, then Render, then Vercel, then come back to Render to set the CORS origin.

### 1. Upstash: create the Redis database

1. Sign in at <https://console.upstash.com> and choose **Create Database** (Redis).
2. Pick a name and the region closest to your Render region. The free plan is enough to start.
3. Open the database and find the **REST API** section. Copy two values:
   - `UPSTASH_REDIS_REST_URL` (starts with `https://`)
   - `UPSTASH_REDIS_REST_TOKEN`

Use the **REST** URL and token. The `redis://` / `rediss://` connection string shown on the same page is a different interface and will not work here: this app uses the `@upstash/redis` REST client, and the backend refuses to start if the URL is not `https://`.

There is nothing to deploy to Upstash. Do not use the read-only token; the app needs to write.

### 2. Render: deploy the backend

**Option A, Blueprint (easiest).** In Render choose **New → Blueprint**, select the repository, and Render reads `render.yaml`. It asks for the three values marked "sync: false": `FRONTEND_ORIGIN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`. For now set `FRONTEND_ORIGIN` to `https://example.com`; you will correct it in step 4.

**Option B, manual.** Choose **New → Web Service**, select the repository, and set:

| Setting | Value |
| --- | --- |
| Language | Node |
| Root Directory | `apps/backend` |
| Build Command | `cd ../.. && npm ci --include=dev && npx turbo run build --filter=@bhoomojini/backend` |
| Start Command | `node dist/server.js` |
| Health Check Path | `/api/health` |
| Instances | 1 |

Environment variables:

| Variable | Value | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | |
| `NODE_VERSION` | `22` | |
| `FRONTEND_ORIGIN` | `https://YOUR-VERCEL-FRONTEND-URL` | Exact origin, no trailing slash, no path. Comma-separate to allow several. |
| `UPSTASH_REDIS_REST_URL` | from Upstash | |
| `UPSTASH_REDIS_REST_TOKEN` | from Upstash | Secret. Only ever set here. |
| `HTTP_TIMEOUT_MS` | `15000` | Timeout per outbound attempt |
| `MIN_REQUEST_INTERVAL_MS` | `1000` | Minimum gap between outbound request starts |
| `MAX_REQUESTS_PER_SEARCH` | `60` | Outbound attempts per search, retries included |
| `MAX_RETRIES` | `2` | Retries after the first attempt |
| `CACHE_TTL_SECONDS` | `300` | Lifetime of cached upstream responses and results |

Do not set `PORT`: Render provides it (10000 by default) and the app reads it. Optional tuning variables are listed in `apps/backend/.env.example`.

Why the build command starts with `cd ../..`: dependencies are installed once at the repository root (npm workspaces) so the shared package resolves. `--include=dev` is needed because `NODE_ENV=production` would otherwise skip the build tools.

When the deploy finishes, note the service URL, for example `https://bhoomojini-lookup-api.onrender.com`.

### 3. Vercel: deploy the frontend

1. In Vercel choose **Add New → Project** and import the same repository.
2. Set **Root Directory** to `apps/frontend`. Leave "Include files outside the root directory in the Build Step" **enabled** (the default); the shared package lives outside the root directory.
3. Framework preset: **Vite**. Leave the build and install commands alone; `apps/frontend/vercel.json` supplies them.
4. Add one environment variable, for Production (and Preview if you use it):

   | Variable | Value |
   | --- | --- |
   | `VITE_API_BASE_URL` | `https://YOUR-RENDER-BACKEND-URL` (no trailing slash) |

   Optionally `VITE_POLL_INTERVAL_MS` (default `2000`).
5. Deploy and note the site URL, for example `https://bhoomojini-lookup.vercel.app`.

Never add Redis credentials to Vercel. Everything prefixed `VITE_` is embedded in the public JavaScript.

### 4. Connect the two

1. In Render, set `FRONTEND_ORIGIN` to the exact Vercel URL (`https://bhoomojini-lookup.vercel.app`) and save. Render redeploys.
2. If the backend URL ever changes, update `VITE_API_BASE_URL` in Vercel and **redeploy**. Vite reads it at build time, so changing the variable alone does nothing until the next build.
3. Vercel preview deployments have different URLs. Either add each one to `FRONTEND_ORIGIN` (comma separated) or test previews against a local backend. Wildcards are deliberately not supported.

### 5. Verify

```bash
curl https://YOUR-RENDER-BACKEND-URL/api/health
```

Expected: `{"status":"ok","uptimeSeconds":12}`

```bash
curl https://YOUR-RENDER-BACKEND-URL/api/ready
```

Expected: `{"status":"ready","checks":{"redis":"ok"}}`. A `503` here means Redis is unreachable; see [Troubleshooting](#troubleshooting).

Then open the Vercel URL, enter an application number and press **Search**. You should see the progress bar advance and end in a result.

### Alternative: backend on Vercel (Mumbai)

Use this instead of Render if the backend must run in India. The government service did not accept connections from Render's regions during testing.

The backend then runs as a Vercel Function in the `bom1` (Mumbai) region. It is a **second Vercel project** on the same repository, separate from the frontend project.

1. In Vercel choose **Add New → Project** and import the repository again.
2. Set **Root Directory** to `apps/backend`. Leave "Include files outside the root directory in the Build Step" enabled.
3. Leave Framework Preset as **Other** and the build settings empty; `apps/backend/vercel.json` supplies them, including the region and a 300 second function limit.
4. Add the environment variables:

   | Variable | Value |
   | --- | --- |
   | `NODE_ENV` | `production` |
   | `FRONTEND_ORIGIN` | `https://YOUR-FRONTEND-VERCEL-URL` |
   | `UPSTASH_REDIS_REST_URL` | from Upstash |
   | `UPSTASH_REDIS_REST_TOKEN` | from Upstash |

   The tuning variables (`HTTP_TIMEOUT_MS` and so on) are optional and default to the same values as on Render.
5. Deploy, then open `https://YOUR-BACKEND-VERCEL-URL/api/ready`. It should show `{"status":"ready","checks":{"redis":"ok"}}`.
6. In the **frontend** project set `VITE_API_BASE_URL` to the backend project's URL and redeploy it.

How it differs from a long-running server (`src/vercel.ts`):

- A search keeps running after its `202` response because the function registers it with Vercel's `waitUntil`. This needs Fluid Compute, which is the default for new projects.
- A function may run for at most 300 seconds, so each search is stopped at 270 seconds and recorded as `SEARCH_INCOMPLETE` with reason `INTERRUPTED`. Searching again continues from the cache. Change the limit with `MAX_SEARCH_DURATION_MS`, keeping it below `maxDuration` in `vercel.json`.
- Vercel may run several instances. Outbound pacing is still global because it is coordinated in Redis; the per-IP limiter and the cap on simultaneous searches are per instance.
- If your plan does not allow a 300 second `maxDuration`, lower it in `vercel.json` and set `MAX_SEARCH_DURATION_MS` about 30 seconds below it.

Use a production deployment URL for the backend. Preview deployments are protected by Vercel login by default, which blocks the browser's API calls.

## API reference

Base URL: the backend. All bodies are JSON.

### `POST /api/searches`

```json
{
  "applicationNumber": "23060226995752",
  "districtCode": "23",
  "talukCode": "6",
  "fromDate": "2026-02-02",
  "toDate": "2026-07-08"
}
```

All five fields are required strings. `applicationNumber` is 5 to 30 letters or digits and must be a JSON string; a JSON number is rejected so that leading zeros and long numbers are never altered. Codes are 1 to 3 digits. Dates are real calendar dates in `YYYY-MM-DD`, with `fromDate` not after `toDate`. Unknown fields are rejected.

`202 Accepted`, a new search was started:

```json
{
  "searchId": "5d719cd3-0653-467f-942f-3fe1898f9f2b",
  "status": "QUEUED",
  "message": "Search queued successfully",
  "query": { "applicationNumber": "23060226995752", "districtCode": "23", "talukCode": "6", "fromDate": "2026-02-02", "toDate": "2026-07-08" },
  "surveyorsChecked": 0,
  "totalSurveyors": null,
  "requestsMade": 0,
  "cacheHits": 0,
  "skippedRecords": 0,
  "elapsedMs": 0,
  "createdAt": "2026-10-10T06:57:09.069Z"
}
```

`202` with `"deduplicated": true` means an identical search was already running and you were given its `searchId`.

`200 OK` with `"cached": true` means a completed answer for exactly these filters was found in the cache; the body is the full terminal status shown below, so no polling is needed.

### `GET /api/searches/:id`

Running:

```json
{
  "searchId": "5d719cd3-0653-467f-942f-3fe1898f9f2b",
  "status": "RUNNING",
  "message": "Searching application records",
  "surveyorsChecked": 12,
  "totalSurveyors": 44,
  "requestsMade": 13,
  "cacheHits": 0,
  "skippedRecords": 0,
  "elapsedMs": 14210,
  "createdAt": "2026-10-10T06:57:09.069Z",
  "query": { "...": "as submitted" }
}
```

Found (this is a real response from the live service for the default filters):

```json
{
  "searchId": "5d719cd3-0653-467f-942f-3fe1898f9f2b",
  "status": "FOUND",
  "message": "Application found. It is allotted to surveyor VINODBK.",
  "surveyorsChecked": 1,
  "totalSurveyors": 44,
  "requestsMade": 2,
  "cacheHits": 0,
  "skippedRecords": 0,
  "elapsedMs": 1102,
  "createdAt": "2026-10-10T06:57:09.069Z",
  "finishedAt": "2026-10-10T06:57:10.171Z",
  "result": {
    "applicationNumber": "23060226995752",
    "surveyor": "VINODBK",
    "applicationType": "TR",
    "allottedDate": "25/06/2026",
    "surveyDate": "06/07/2026",
    "district": "ಹಾಸನ",
    "taluk": "ಅರಕಲಗೂಡು"
  }
}
```

Not found: `"status": "NOT_FOUND"`, with `surveyorsChecked` equal to `totalSurveyors` and no `result`.

Incomplete:

```json
{
  "status": "SEARCH_INCOMPLETE",
  "reason": "UPSTREAM_UNAVAILABLE",
  "message": "The Bhoomojini service did not respond reliably, so not every surveyor could be checked. Please try again shortly.",
  "surveyorsChecked": 20,
  "totalSurveyors": 44
}
```

| `reason` | Cause |
| --- | --- |
| `UPSTREAM_UNAVAILABLE` | Network errors, timeouts or HTTP 5xx persisted through all retries |
| `UPSTREAM_REJECTED` | The service answered with a non-retryable status such as 400 or 403 |
| `INVALID_UPSTREAM_RESPONSE` | The service answered 200 with a body that could not be validated |
| `RATE_LIMITED` | HTTP 429 persisted, or the required cooldown is longer than a search will wait |
| `CIRCUIT_OPEN` | Requests are paused after repeated failures |
| `DISPATCH_BUSY` | Too many searches were queued for the single outbound slot |
| `REQUEST_BUDGET_EXHAUSTED` | `MAX_REQUESTS_PER_SEARCH` was reached first |
| `INTERRUPTED` | The server restarted or stopped while the search was running |
| `INTERNAL_ERROR` | Unexpected failure, for example Redis became unreachable mid-search |

### `POST /api/searches/:id/cancel`

Returns `202` with the current status while the search is still active (cancellation takes effect within a few seconds), or `200` with the final status if it had already finished.

### `GET /api/health` and `GET /api/ready`

`/api/health` is a liveness check that touches nothing external. `/api/ready` pings Redis and returns `503` with `{"status":"not_ready","checks":{"redis":"unavailable"}}` if it cannot.

### Errors

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Please correct the highlighted fields",
    "details": [{ "field": "toDate", "message": "To date must be on or after the from date" }]
  }
}
```

| HTTP | `code` |
| --- | --- |
| 400 | `VALIDATION_ERROR`, `INVALID_JSON` |
| 403 | `ORIGIN_NOT_ALLOWED` |
| 404 | `SEARCH_NOT_FOUND`, `NOT_FOUND` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 429 | `TOO_MANY_REQUESTS` |
| 500 | `INTERNAL_ERROR` |
| 503 | `SERVER_BUSY`, `SHUTTING_DOWN` |

## How a search works

1. Validate the request.
2. Look for a completed result for the same application number and filters. If present, return it.
3. If an identical search is already running, attach to it.
4. Fetch the surveyor list (Endpoint A), or use its cached copy.
5. Keep only rows for the requested taluk, then de-duplicate `Sur_name`.
6. For each surveyor, strictly one at a time: use cached records or fetch them (Endpoint B), validate, and compare each `Appl_no` to the input with exact string equality.
7. On a match, stop immediately and return `FOUND`.
8. If the loop finishes, return `NOT_FOUND`.
9. Any failure that prevents a surveyor from being checked ends the search as `SEARCH_INCOMPLETE`.
10. Progress is written to Redis after every surveyor.

The surveyor is never guessed from the application number.

### What the live service actually returns

The examples this project started from did not show two things that were confirmed by a single probe of each endpoint during development. Both are handled and covered by tests.

- **Responses are double-encoded.** The body is a JSON *string* whose content is the JSON array. The parser unwraps it, and also accepts a plain array in case that changes.
- **Endpoint A ignores the taluk.** It returns every surveyor in the district (376 rows across 8 taluks for Hassan), each carrying a `TalukCode`. The app filters to the requested taluk (44 surveyors for Arkalgud). Without this filter a search would need hundreds of requests and could never finish inside the request budget. A row with no `TalukCode` at all is kept, on the principle that checking one surveyor too many is safe and skipping one is not.

Other details: some surveyor names carry trailing spaces and are sent back to the service exactly as received; `Appl_no` values are trimmed of surrounding whitespace before comparison; records with no `Appl_no` cannot be compared, so they are counted in `skippedRecords` and mentioned in the not-found message.

## Rate limiting and safeguards

The values below are conservative starting points, not published limits of the government service.

| Safeguard | Default | Setting |
| --- | --- | --- |
| Concurrent outbound requests, globally | 1 | fixed |
| Minimum gap between request starts | 1000 ms | `MIN_REQUEST_INTERVAL_MS` |
| Timeout per attempt | 15 s | `HTTP_TIMEOUT_MS` |
| Outbound attempts per search, retries included | 60 | `MAX_REQUESTS_PER_SEARCH` |
| Retries after the first attempt | 2 | `MAX_RETRIES` |
| Backoff | exponential with jitter, from 1 s | fixed |
| HTTP 429 | pause all dispatch for `Retry-After`, or 30 s if absent | fixed |
| Circuit breaker | opens for 30 s after 5 consecutive network or 5xx failures | `CIRCUIT_FAILURE_THRESHOLD`, `CIRCUIT_OPEN_MS` |
| Longest cooldown a search will wait out | 60 s | `MAX_BLOCK_WAIT_MS` |
| Longest wait for the outbound slot | 120 s | `MAX_DISPATCH_WAIT_MS` |
| Simultaneous searches per instance | 5 | `MAX_ACTIVE_SEARCHES` |

All outbound requests go through one dispatcher (`queue/dispatcher.ts`). Its coordination lives in Redis, so it holds even if more than one backend instance is running:

- A lock taken with `SET NX PX` allows one request at a time. Its TTL is longer than any single attempt, so a crashed process cannot hold it forever. It is released with a compare-and-delete script so one process can never release another's lock.
- A "next start" timestamp enforces the gap between requests.
- A "block" record pauses every instance during a 429 cooldown or while the circuit is open.

There is no IP rotation, bursting or any other attempt to get around server-side controls.

With the defaults, a search over 44 surveyors makes at most 45 requests and takes about 45 to 60 seconds when nothing is cached.

## Redis keys

| Key | Contents | TTL |
| --- | --- | --- |
| `bhoomojini:v1:surveyors:{district}:{taluk}:{from}:{to}` | Validated surveyor names | `CACHE_TTL_SECONDS` |
| `bhoomojini:v1:records:{district}:{taluk}:{from}:{to}:{surname}` | Validated records for one surveyor | `CACHE_TTL_SECONDS` |
| `bhoomojini:v1:search:{district}:{taluk}:{from}:{to}:{applicationNumber}` | Completed `FOUND` / `NOT_FOUND` result | `CACHE_TTL_SECONDS` |
| `bhoomojini:v1:job:{searchId}` | Search state, progress, heartbeat | 24 h |
| `bhoomojini:v1:job:{searchId}:cancel` | Cancellation flag | 1 h |
| `bhoomojini:v1:inflight:{...}:{applicationNumber}` | Id of the search currently running for these filters | 30 min |
| `bhoomojini:v1:dispatch:lock` / `next-start` / `block` / `failures` | Global dispatcher coordination | short |

Only validated successful responses are cached. Failed, cancelled and incomplete searches are never stored as results. Cached records are shared between searches with the same filters, so a second application number in the same taluk and date range usually needs no outbound requests at all for five minutes.

Bump the `v1` prefix in `redis/keys.ts` if the stored shapes ever change.

## Security

- **Outbound allow-list.** The two government URLs are constants in `services/govClient.ts`. No part of a URL is built from user input, redirects are refused, and there is no generic fetch or proxy route.
- **CORS.** Only origins listed in `FRONTEND_ORIGIN` are allowed. Requests carrying any other `Origin` get `403`. Wildcards are rejected at startup, and production origins must be `https://`.
- **Validation.** Every request body and path parameter is validated with Zod. Every upstream response and every cache entry is validated before use.
- **Abuse protection.** Per-IP limits (10 search creations and 240 reads per minute), a 10 kB body limit, a cap on simultaneous searches, and `helmet` security headers.
- **Secrets.** Redis credentials exist only in the backend environment. Error responses never include internal messages or stack traces.
- **Logging.** Logs contain search ids, counts and status only. Application numbers, surveyor names and upstream payloads are not logged.
- **HTTPS.** Vercel and Render both terminate TLS; the backend sends HSTS.

## Testing

No automated test contacts the government service. Backend tests use a mocked upstream, an in-memory Redis and a virtual clock; browser tests mock the backend at the network layer and fail if anything tries to reach the government host.

| Suite | Covers |
| --- | --- |
| `apps/backend/tests/search.test.ts` | Exact match, complete not-found, duplicate surveyors, taluk filtering, malformed and empty responses, network failures, timeouts, 429 and `Retry-After`, cache hits and expiry, budget exhaustion, cancellation, restarts and interrupted searches, concurrent searches and global rate limiting, lock recovery, circuit breaker |
| `apps/backend/tests/api.test.ts` | Routes, validation, status codes, CORS, per-IP limiting, safe errors |
| `apps/backend/tests/units.test.ts` | Parsing, `Retry-After`, outbound allow-list, configuration |
| `apps/frontend/src/format.test.ts` | Formatting, recent searches |
| `apps/frontend/e2e/search.spec.ts` | Progress, each terminal state, validation, cancel, refresh, connection loss; run on desktop and phone screen sizes |

## Troubleshooting

**`/api/ready` returns 503, or the backend exits at startup**

- Check that `UPSTASH_REDIS_REST_URL` begins with `https://`. A `redis://` or `rediss://` URL is the wrong one; copy the value from the **REST API** section.
- Check the token is the read-write token and has no stray spaces or quotes.
- Startup failures are printed in the Render logs as `startup failed` with the name of the offending variable.

**The page says "Could not reach the server"**

- Open `https://YOUR-RENDER-BACKEND-URL/api/health` directly. If it does not load, the backend is down or still deploying.
- If it loads, this is almost always CORS. Open the browser console: a CORS error means `FRONTEND_ORIGIN` in Render does not exactly match the address in the browser's address bar. Check for `http` vs `https`, `www`, a trailing slash, or a preview URL.
- Confirm `VITE_API_BASE_URL` is set in Vercel and that you redeployed after setting it. If it is missing, the page shows a "not configured" banner.

**The first search takes a long time to start**

Render's free plan stops an idle service after about 15 minutes and takes up to a minute to wake it. The page shows "The server is waking up" and waits up to 75 seconds. A paid instance avoids this.

**Searches end as `SEARCH_INCOMPLETE` with `INTERRUPTED`**

The backend restarted during the search: a deploy, a free-plan idle stop, or a crash. Search again; surveyors already checked in the last five minutes are served from the cache, so the new search continues roughly where the old one stopped.

**Searches end with `REQUEST_BUDGET_EXHAUSTED`**

The taluk has more surveyors than the budget allows, or retries used it up. Search again to continue from the cache, or raise `MAX_REQUESTS_PER_SEARCH`.

**Searches end with `UPSTREAM_UNAVAILABLE`, `RATE_LIMITED` or `CIRCUIT_OPEN`**

The government service is slow, down or refusing requests. Wait a few minutes. If timeouts are frequent, raise `HTTP_TIMEOUT_MS`. Do not lower `MIN_REQUEST_INTERVAL_MS` to compensate.

**"Too many requests"**

The per-IP limit was hit. Wait a minute. Users behind one shared address share a limit.

**Upstash command usage**

A full uncached search uses roughly 500 Redis commands, and each progress poll uses one. If you approach your plan's limit, raise `VITE_POLL_INTERVAL_MS` and `CACHE_TTL_SECONDS`.

## Known limitations

- **Searches run inside the web process.** If that process stops, its running searches stop. They are recorded as `SEARCH_INCOMPLETE` (on graceful shutdown immediately; after a crash, once the heartbeat has been silent for `STALE_JOB_MS`, 90 seconds by default). **Persisted job state alone does not resume interrupted work**; nothing picks a stopped search back up. Recovery is manual: searching again reuses the cached responses.
- **Run one instance.** Outbound rate limiting is coordinated through Redis and is safe with several instances. The per-IP request limiter and the cap on simultaneous searches are per instance, so with N instances those two limits are effectively N times higher.
- **Results can be up to five minutes old**, including a `NOT_FOUND`. Lower `CACHE_TTL_SECONDS` if that matters.
- **One match is reported.** The search stops at the first surveyor holding the number. If the service ever lists one application under two surveyors, only the first is shown.
- **`NOT_FOUND` is only as complete as the surveyor list.** It means none of the surveyors the service listed for that taluk and date range has the number. An application outside the date range, or in another taluk, will not be found.
- **Upstream behaviour is observed, not documented.** The response format was learned from the live service and may change. A change that breaks validation produces `SEARCH_INCOMPLETE`, never a wrong answer.
- **Clock-based pacing.** Request spacing uses each instance's own clock. Normal clock differences between instances are far smaller than the one-second gap.
- **Recent searches are per browser**, kept in `localStorage`, and are not synchronised between devices.

## Future: migrating to BullMQ

Move to a queue with dedicated workers when searches must survive restarts, when many users search at once, or when the web tier needs to scale independently.

1. **Add a TCP Redis connection.** BullMQ uses `ioredis` and needs the `rediss://` connection string, not the REST interface. Add `REDIS_URL` alongside the existing REST variables; the two are not interchangeable. BullMQ polls Redis continuously, so check the effect on Upstash command usage and choose a suitable plan.
2. **Create a worker app** at `apps/worker`, deployed as a Render Background Worker. `runSearch` in `queue/searchRunner.ts` already has no dependency on Express and can be called from a BullMQ `Worker` processor unchanged.
3. **Enqueue instead of running in-process.** In `SearchService.create`, replace `this.start(job)` with `queue.add('search', { searchId }, { jobId: searchId })`. Using the search id as the job id keeps de-duplication.
4. **Keep the API contract.** `GET /api/searches/:id` continues to read `bhoomojini:v1:job:{id}`; the worker writes the same shape. The frontend needs no change.
5. **Let BullMQ own retries and stalls.** Stalled-job detection replaces the heartbeat and orphan logic, and a stalled search is re-run automatically, resuming cheaply from the response cache. Set worker `concurrency: 1`.
6. **Keep the dispatcher.** The Redis-coordinated gate remains the single place outbound requests are paced. BullMQ's own rate limiter can be added on top but should not replace the 429 and circuit-breaker handling.
7. **Cancellation** stays as it is: the cancel flag in Redis is checked between surveyors.
# bhoomi
# bhoomi
# bhoomi
# bhoomi
# bhoomi
# bhoomi
# bhoomi
