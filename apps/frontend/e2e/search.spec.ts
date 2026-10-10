import { expect, test, type Page, type Route } from '@playwright/test';

const ID = '11111111-2222-4333-8444-555555555555';
const APPL = '23060226995752';

const base = (extra: Record<string, unknown> = {}) => ({
  searchId: ID,
  status: 'RUNNING',
  message: 'Searching application records',
  query: { applicationNumber: APPL, districtCode: '23', talukCode: '6', fromDate: '2026-02-02', toDate: '2026-07-08' },
  surveyorsChecked: 0,
  totalSurveyors: null,
  requestsMade: 0,
  cacheHits: 0,
  skippedRecords: 0,
  elapsedMs: 1000,
  createdAt: '2026-07-01T00:00:00.000Z',
  ...extra,
});

const FOUND = base({
  status: 'FOUND',
  message: 'Application found.',
  surveyorsChecked: 12,
  totalSurveyors: 44,
  requestsMade: 13,
  elapsedMs: 14000,
  result: {
    applicationNumber: APPL,
    surveyor: 'VINODBK',
    applicationType: 'TR',
    allottedDate: '25/06/2026',
    surveyDate: '06/07/2026',
    district: 'ಹಾಸನ',
    taluk: 'ಅರಕಲಗೂಡು',
  },
});

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

/**
 * Mocks the backend. `polls` is the sequence of answers to GET /api/searches/:id; the last one repeats.
 * Any request to the government host fails the test outright.
 */
async function mockBackend(page: Page, options: { create?: [number, unknown]; polls?: unknown[] } = {}) {
  const seen = { creates: [] as unknown[], polls: 0, cancels: 0, government: 0 };
  const polls = options.polls ?? [FOUND];

  await page.route('**/*karnataka.gov.in/**', (route) => {
    seen.government += 1;
    return route.abort();
  });
  await page.route('**/api/searches', (route) => {
    seen.creates.push(route.request().postDataJSON());
    const [status, body] = options.create ?? [202, base({ status: 'QUEUED', message: 'Search queued successfully' })];
    return json(route, status, body);
  });
  await page.route(`**/api/searches/${ID}`, (route) => {
    const body = polls[Math.min(seen.polls, polls.length - 1)];
    seen.polls += 1;
    return json(route, 200, body);
  });
  await page.route(`**/api/searches/${ID}/cancel`, (route) => {
    seen.cancels += 1;
    return json(route, 202, base({ message: 'Cancellation requested' }));
  });
  return seen;
}

const fillAndSearch = async (page: Page, applicationNumber = APPL) => {
  await page.getByLabel('Application number').fill(applicationNumber);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
};

test('shows progress while searching, then the matched surveyor, and stops polling', async ({ page }) => {
  const seen = await mockBackend(page, {
    polls: [
      base({ surveyorsChecked: 0, totalSurveyors: null }),
      base({ surveyorsChecked: 5, totalSurveyors: 44, requestsMade: 6 }),
      base({ surveyorsChecked: 11, totalSurveyors: 44, requestsMade: 12 }),
      FOUND,
    ],
  });
  await page.goto('/');
  await fillAndSearch(page);

  await expect(page.getByTestId('status-badge')).toHaveText(/Queued|Searching/);
  await expect(page.getByTestId('progress-label')).toHaveText('Checked 11 of 44 surveyors');
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
  await expect(page.getByRole('button', { name: 'Cancel search' })).toBeVisible();

  await expect(page.getByTestId('status-panel')).toHaveAttribute('data-status', 'FOUND');
  await expect(page.getByTestId('surveyor-name')).toHaveText('VINODBK');
  const panel = page.getByTestId('status-panel');
  for (const text of [APPL, 'TR', '25/06/2026', '06/07/2026', 'ಹಾಸನ', 'ಅರಕಲಗೂಡು', '12 / 44']) {
    await expect(panel).toContainText(text);
  }
  await expect(page.getByRole('button', { name: 'Cancel search' })).toHaveCount(0);

  // The application number is sent as a string, exactly as typed.
  expect(seen.creates).toEqual([
    { applicationNumber: APPL, districtCode: '23', talukCode: '6', fromDate: '2026-02-02', toDate: '2026-07-08' },
  ]);

  // Terminal state: no further polling.
  const pollsAtEnd = seen.polls;
  await page.waitForTimeout(1200);
  expect(seen.polls).toBe(pollsAtEnd);
  expect(seen.government).toBe(0);
});

test('copies the result to the clipboard', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'clipboard permissions are Chromium-only');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockBackend(page);
  await page.goto('/');
  await fillAndSearch(page);

  await page.getByRole('button', { name: 'Copy result' }).click();
  await expect(page.getByRole('button', { name: /Copied/ })).toBeVisible();

  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(`Application number: ${APPL}`);
  expect(copied).toContain('Surveyor: VINODBK');
  expect(copied).toContain('Taluk: ಅರಕಲಗೂಡು');
});

test('shows a completed not-found search as not found', async ({ page }) => {
  await mockBackend(page, {
    polls: [
      base({
        status: 'NOT_FOUND',
        surveyorsChecked: 44,
        totalSurveyors: 44,
        requestsMade: 45,
        message: 'All 44 surveyors were checked and this application number was not found for the selected district, taluk and dates.',
      }),
    ],
  });
  await page.goto('/');
  await fillAndSearch(page, '99999999999999');

  await expect(page.getByRole('heading', { name: 'Application not found' })).toBeVisible();
  await expect(page.getByTestId('status-panel')).toContainText('All 44 surveyors were checked');
  await expect(page.getByTestId('surveyor-name')).toHaveCount(0);
});

test('never presents an incomplete search as not found', async ({ page }) => {
  const seen = await mockBackend(page, {
    polls: [
      base({
        status: 'SEARCH_INCOMPLETE',
        reason: 'UPSTREAM_UNAVAILABLE',
        surveyorsChecked: 20,
        totalSurveyors: 44,
        message: 'The Bhoomojini service did not respond reliably, so not every surveyor could be checked.',
      }),
    ],
  });
  await page.goto('/');
  await fillAndSearch(page);

  await expect(page.getByRole('heading', { name: 'Search could not be completed' })).toBeVisible();
  await expect(page.getByTestId('status-badge')).toHaveText('Search incomplete');
  await expect(page.getByTestId('status-panel')).toContainText('This does not mean the application was not found');
  await expect(page.getByRole('heading', { name: 'Application not found' })).toHaveCount(0);
  await expect(page.getByTestId('status-panel')).toContainText('20 / 44');

  // "Try again" starts a new search with the same details.
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => seen.creates.length).toBe(2);
  expect(seen.creates[1]).toEqual(seen.creates[0]);
});

test('validates the form before contacting the backend', async ({ page }) => {
  const seen = await mockBackend(page);
  await page.goto('/');

  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('Application number is required')).toBeVisible();

  await page.getByLabel('Application number').fill('2306 0226');
  await page.getByLabel('From date').fill('2026-08-01');
  await page.getByLabel('District code').fill('ab');
  await page.getByRole('button', { name: 'Search', exact: true }).click();

  await expect(page.getByText('no spaces')).toBeVisible();
  await expect(page.getByText('To date must be on or after the from date')).toBeVisible();
  await expect(page.getByText('District code must be 1 to 3 digits')).toBeVisible();
  expect(seen.creates).toHaveLength(0);

  await page.getByRole('button', { name: /Reset to Hassan/ }).click();
  await expect(page.getByLabel('From date')).toHaveValue('2026-02-02');
  await expect(page.getByLabel('District code')).toHaveValue('23');
});

test('shows field errors returned by the server', async ({ page }) => {
  await mockBackend(page, {
    create: [400, { error: { code: 'VALIDATION_ERROR', message: 'Please correct the highlighted fields', details: [{ field: 'talukCode', message: 'Taluk code is not valid' }] } }],
  });
  await page.goto('/');
  await fillAndSearch(page);

  await expect(page.getByTestId('error')).toContainText('Please correct the highlighted fields');
  await expect(page.getByText('Taluk code is not valid')).toBeVisible();
});

test('cancels a running search', async ({ page }) => {
  const running = base({ surveyorsChecked: 3, totalSurveyors: 44 });
  const polls: unknown[] = [running];
  const seen = await mockBackend(page, { polls });
  await page.goto('/');
  await fillAndSearch(page);

  await expect(page.getByTestId('progress-label')).toHaveText('Checked 3 of 44 surveyors');
  polls[0] = base({ status: 'CANCELLED', message: 'Search cancelled.', surveyorsChecked: 3, totalSurveyors: 44 });
  await page.getByRole('button', { name: 'Cancel search' }).click();

  await expect(page.getByRole('heading', { name: 'Search cancelled' })).toBeVisible();
  expect(seen.cancels).toBe(1);
  await expect(page.getByRole('button', { name: 'Search again' })).toBeVisible();
});

test('restores a search after a browser refresh', async ({ page }) => {
  const seen = await mockBackend(page, { polls: [base({ surveyorsChecked: 7, totalSurveyors: 44 })] });
  await page.goto('/');
  await fillAndSearch(page);
  await expect(page.getByTestId('progress-label')).toHaveText('Checked 7 of 44 surveyors');
  await expect(page).toHaveURL(new RegExp(`search=${ID}`));

  await page.reload();

  await expect(page.getByTestId('progress-label')).toHaveText('Checked 7 of 44 surveyors');
  await expect(page.getByLabel('Application number')).toHaveValue(APPL);
  expect(seen.creates).toHaveLength(1); // the refresh re-attached; it did not start a second search
  await expect(page.getByRole('heading', { name: 'Recent searches on this device' })).toBeVisible();
});

test('explains an expired search link', async ({ page }) => {
  await page.route(`**/api/searches/${ID}`, (route) =>
    json(route, 404, { error: { code: 'SEARCH_NOT_FOUND', message: 'No search exists with this id.' } }),
  );
  await page.goto(`/?search=${ID}`);
  await expect(page.getByTestId('error')).toContainText('expired or does not exist');
});

test('reports an unreachable backend and lets the user retry', async ({ page }) => {
  let online = false;
  await page.route('**/api/searches', (route) =>
    online ? json(route, 200, { ...FOUND, cached: true }) : route.abort('connectionrefused'),
  );
  await page.goto('/');
  await fillAndSearch(page);

  await expect(page.getByTestId('error')).toContainText('Could not reach the server');
  await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeEnabled();

  online = true;
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByTestId('surveyor-name')).toHaveText('VINODBK');
  await expect(page.getByText('Saved result')).toBeVisible();
});

test('retries progress checks through a connection blip, then gives up with a way back', async ({ page }) => {
  let fail = true;
  await mockBackend(page);
  await page.route(`**/api/searches/${ID}`, (route) => (fail ? route.abort('connectionreset') : json(route, 200, FOUND)));
  await page.goto('/');
  await fillAndSearch(page);

  await expect(page.getByTestId('notice')).toContainText('Connection problem. Retrying');
  await expect(page.getByTestId('error')).toContainText('Lost contact with the server', { timeout: 20_000 });

  fail = false;
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByTestId('surveyor-name')).toHaveText('VINODBK');
});

test('fits a phone screen without horizontal scrolling', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  await fillAndSearch(page);
  await expect(page.getByTestId('surveyor-name')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
