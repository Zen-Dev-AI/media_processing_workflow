import type { Page, Request } from '@playwright/test';
import { expect, test } from '../fixtures/auth.fixture.js';
import {
  approveJob,
  FINAL_STATUS_TIMEOUT_MS,
  uploadFixture,
  waitForJobDetail,
} from '../fixtures/uploads.js';
import { API_URL } from '../setup/env.js';

// Live job updates (add-live-job-updates): GET /job-events, and the job page
// following it instead of polling, or polling when it cannot.

/** Longer than three polling intervals (2 s each). */
const QUIET_WINDOW_MS = 7_000;

/**
 * Reads GET /job-events with Node's fetch (Playwright's request client
 * waits for the whole body, and this one never ends) until `text` appears.
 */
async function readStreamUntil(
  accessToken: string,
  start: () => Promise<string>,
): Promise<{ jobId: string; received: string }> {
  const controller = new AbortController();
  try {
    const res = await fetch(`${API_URL}/job-events`, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let received = (await reader.read()).value ?? '';
    expect(received).toContain('retry: 1000');

    const jobId = await start();
    const expected = `event: job-changed\ndata: {"jobId":"${jobId}"}\n\n`;
    const deadline = Date.now() + 30_000;
    while (!received.includes(expected) && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value;
    }
    return { jobId, received };
  } finally {
    controller.abort();
  }
}

/** Records the page's GET requests for one job (not its playlists). */
function recordJobRequests(page: Page, jobId: string): Request[] {
  const requests: Request[] = [];
  page.on('request', (req) => {
    if (
      req.method() === 'GET' &&
      new URL(req.url()).pathname === `/jobs/${jobId}`
    ) {
      requests.push(req);
    }
  });
  return requests;
}

async function openStreamedPage(page: Page, jobId: string): Promise<void> {
  const stream = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/job-events' && res.status() === 200,
  );
  await page.goto(`/jobs/${jobId}`);
  await stream;
}

test.describe('Job events (API)', () => {
  test('GET /job-events needs a token', async () => {
    const res = await fetch(`${API_URL}/job-events`);

    expect(res.status).toBe(401);
  });

  test('an upload sends job-changed events naming its job', async ({
    account,
    request,
  }) => {
    const { jobId, received } = await readStreamUntil(account.accessToken, () =>
      uploadFixture(request, 'clip.mp4', 'video/mp4'),
    );

    expect(received).toContain(
      `event: job-changed\ndata: {"jobId":"${jobId}"}\n\n`,
    );
  });
});

test.describe('Live job page', () => {
  test('follows a job through processing and review with no fixed-interval requests', async ({
    page,
    request,
  }) => {
    const id = await uploadFixture(request, 'clip.mp4', 'video/mp4');
    await waitForJobDetail(request, id, [
      'queued',
      'running',
      'awaiting_review',
    ]);
    const jobRequests = recordJobRequests(page, id);
    await openStreamedPage(page, id);

    await expect(page.getByTestId('job-status')).toHaveText('awaiting review', {
      timeout: FINAL_STATUS_TIMEOUT_MS,
    });

    // Let the refetch of the last batch of events (250 ms) finish first.
    await page.waitForTimeout(1_000);
    // Nothing changes while the job waits for review: polling would ask
    // three times in this window, the stream asks never.
    const before = jobRequests.length;
    await page.waitForTimeout(QUIET_WINDOW_MS);
    expect(jobRequests).toHaveLength(before);

    // Approved elsewhere: the event brings it in.
    await approveJob(request, id);
    await expect(page.getByTestId('job-status')).toHaveText('succeeded');
    expect(jobRequests.length).toBeGreaterThan(before);
  });

  test('still follows the job by polling when the stream is blocked', async ({
    page,
    request,
  }) => {
    await page.route('**/job-events', (route) => route.abort());
    const id = await uploadFixture(request, 'clip.mp4', 'video/mp4');
    await waitForJobDetail(request, id, [
      'queued',
      'running',
      'awaiting_review',
    ]);
    const jobRequests = recordJobRequests(page, id);
    await page.goto(`/jobs/${id}`);

    await expect(page.getByTestId('job-status')).toHaveText('awaiting review', {
      timeout: FINAL_STATUS_TIMEOUT_MS,
    });
    const before = jobRequests.length;
    await page.waitForTimeout(QUIET_WINDOW_MS);
    expect(jobRequests.length).toBeGreaterThanOrEqual(before + 2);

    await approveJob(request, id);
    await expect(page.getByTestId('job-status')).toHaveText('succeeded');
  });
});
