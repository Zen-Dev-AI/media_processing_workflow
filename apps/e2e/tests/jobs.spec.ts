import type { APIRequestContext } from '@playwright/test';
import {
  type Job,
  JobListResponseSchema,
  JobResponseSchema,
  type JobScenario,
} from '@repo/contracts/jobs';
import { expect, test } from '../fixtures/db.fixture.js';
import { API_URL } from '../setup/env.js';

// A failing job retries its processing step (3 attempts with backoff) before it
// is marked failed, which takes several seconds. Allow for that plus polling.
const FINAL_STATUS_TIMEOUT_MS = 30_000;

async function createJob(
  request: APIRequestContext,
  scenario?: JobScenario,
): Promise<Job> {
  const res = await request.post(`${API_URL}/jobs`, {
    data: scenario ? { scenario } : undefined,
  });
  expect(res.status()).toBe(201);
  return JobResponseSchema.parse(await res.json()).job;
}

async function listJobs(request: APIRequestContext): Promise<Job[]> {
  const res = await request.get(`${API_URL}/jobs`);
  expect(res.status()).toBe(200);
  return JobListResponseSchema.parse(await res.json()).jobs;
}

/** Polls GET /jobs until the job reaches a final status, then returns it. */
async function waitForFinalJob(
  request: APIRequestContext,
  id: string,
): Promise<Job> {
  let job: Job | undefined;
  await expect
    .poll(
      async () => {
        job = (await listJobs(request)).find((j) => j.id === id);
        return job?.status;
      },
      { timeout: FINAL_STATUS_TIMEOUT_MS },
    )
    .toMatch(/^(succeeded|failed)$/);
  return job!;
}

test.describe('Jobs walking skeleton', () => {
  test.beforeEach(async ({ resetDb }) => {
    await resetDb();
  });

  test.describe('API', () => {
    test('creates a job with no body and processing succeeds', async ({
      request,
    }) => {
      const created = await createJob(request);
      expect(created.status).toBe('queued');
      expect(created.errorMessage).toBeNull();

      const job = await waitForFinalJob(request, created.id);
      expect(job.status).toBe('succeeded');
      expect(job.errorMessage).toBeNull();
      expect(job.startedAt).not.toBeNull();
      expect(job.completedAt).not.toBeNull();
    });

    test('a job with the fail scenario ends failed with a safe message', async ({
      request,
    }) => {
      const created = await createJob(request, 'fail');

      const job = await waitForFinalJob(request, created.id);
      expect(job.status).toBe('failed');
      expect(job.errorMessage).toBe('Simulated processing failure');
      expect(job.completedAt).not.toBeNull();
    });

    test('rejects an invalid scenario with 400 and stores no job', async ({
      request,
    }) => {
      const res = await request.post(`${API_URL}/jobs`, {
        data: { scenario: 'explode' },
      });
      expect(res.status()).toBe(400);

      expect(await listJobs(request)).toEqual([]);
    });

    test('lists jobs newest first', async ({ request }) => {
      const first = await createJob(request);
      const second = await createJob(request);

      const jobs = await listJobs(request);
      expect(jobs.map((j) => j.id)).toEqual([second.id, first.id]);
    });
  });

  test.describe('Jobs page', () => {
    test('shows the empty state when there are no jobs', async ({ page }) => {
      await page.goto('/jobs');
      await expect(page.getByTestId('empty-jobs')).toBeVisible();
    });

    test('jobs reach their final status on the page without a reload', async ({
      page,
      request,
    }) => {
      await page.goto('/jobs');
      await expect(page.getByTestId('empty-jobs')).toBeVisible();

      // Created after the page loaded: only polling can bring them in.
      const succeeding = await createJob(request, 'succeed');
      const failing = await createJob(request, 'fail');

      await expect(page.getByTestId(`job-status-${succeeding.id}`)).toHaveText(
        'succeeded',
        { timeout: FINAL_STATUS_TIMEOUT_MS },
      );
      await expect(page.getByTestId(`job-status-${failing.id}`)).toHaveText(
        'failed',
        { timeout: FINAL_STATUS_TIMEOUT_MS },
      );
      await expect(page.getByTestId(`job-error-${failing.id}`)).toHaveText(
        'Simulated processing failure',
      );
      await expect(
        page.getByTestId(`job-error-${succeeding.id}`),
      ).not.toBeAttached();
    });

    test('has no controls to create or change jobs', async ({
      page,
      request,
    }) => {
      await createJob(request);
      await page.goto('/jobs');
      await expect(page.getByTestId('job-table')).toBeVisible();

      const main = page.getByRole('main');
      await expect(main.getByRole('button')).toHaveCount(0);
      await expect(main.getByRole('textbox')).toHaveCount(0);
      await expect(main.getByRole('checkbox')).toHaveCount(0);
      await expect(main.locator('form')).toHaveCount(0);
    });
  });
});
