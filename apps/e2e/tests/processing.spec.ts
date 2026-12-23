import { randomUUID } from 'node:crypto';
import {
  type APIRequestContext,
  type Page,
  request as playwrightRequest,
} from '@playwright/test';
import type { JobDetail, Step } from '@repo/contracts/jobs';
import { STEP_NAMES, type StepName } from '@repo/contracts/steps';
import { uploadKey } from '@repo/contracts/uploads';
import { jobs } from '@repo/db';
import { expect, submitSignIn, test } from '../fixtures/auth.fixture.js';
import {
  approveJob,
  FINAL_STATUS_TIMEOUT_MS,
  getJob,
  postReview,
  rejectJob,
  uploadFixture,
  waitForFinalJobDetail,
  waitForJobDetail,
} from '../fixtures/uploads.js';
import { API_URL } from '../setup/env.js';

// The processing pipeline end to end: promote, probe, the output steps, the
// HLS playlist and the review gate (add-processing-pipeline).

/** Step statuses by name, for compact assertions. */
function statuses(job: JobDetail): Record<StepName, Step['status']> {
  return Object.fromEntries(
    job.steps.map((step) => [step.name, step.status]),
  ) as Record<StepName, Step['status']>;
}

/**
 * A request context with no headers. Signed S3 links are their own
 * credential: S3 rejects a signed request that also carries the API's
 * bearer header.
 */
async function withPlainRequest<T>(
  fn: (plain: APIRequestContext) => Promise<T>,
): Promise<T> {
  const plain = await playwrightRequest.newContext();
  try {
    return await fn(plain);
  } finally {
    await plain.dispose();
  }
}

/** Uploads a fixture and waits until it is awaiting review. */
async function processed(
  request: APIRequestContext,
  fixture: string,
  contentType: string,
): Promise<JobDetail> {
  const id = await uploadFixture(request, fixture, contentType);
  const job = await waitForJobDetail(request, id);
  expect(job.status, job.errorMessage ?? '').toBe('awaiting_review');
  return job;
}

test.describe('Processing (API)', () => {
  test('a video produces a thumbnail, a preview and a 360p stream, then succeeds once approved', async ({
    request,
  }) => {
    const job = await processed(request, 'clip.mp4', 'video/mp4');

    expect(job.steps.map((s) => s.name)).toEqual([...STEP_NAMES]);
    expect(statuses(job)).toEqual({
      promote: 'succeeded',
      probe: 'succeeded',
      thumbnail: 'succeeded',
      preview: 'succeeded',
      // The suite runs with captions off.
      captions: 'skipped',
      hls_360p: 'succeeded',
      // 320x240 source: never upscaled.
      hls_720p: 'skipped',
      hls_1080p: 'skipped',
      hls_playlist: 'succeeded',
      qc_review: 'running',
    });
    expect(job.outputs.preview?.contentType).toBe('video/mp4');
    expect(job.outputs.hlsMasterPath).toBe(`/jobs/${job.id}/hls/master.m3u8`);

    await withPlainRequest(async (plain) => {
      const thumbnail = await plain.get(job.outputs.thumbnailUrl!);
      expect(thumbnail.status()).toBe(200);
      expect(thumbnail.headers()['content-type']).toBe('image/jpeg');

      const preview = await plain.get(job.outputs.preview!.url);
      expect(preview.status()).toBe(200);
      expect(preview.headers()['content-type']).toBe('video/mp4');
    });

    const master = await request.get(`${API_URL}${job.outputs.hlsMasterPath}`);
    expect(master.status()).toBe(200);
    expect(master.headers()['content-type']).toContain(
      'application/vnd.apple.mpegurl',
    );
    const masterEntries = (await master.text())
      .split('\n')
      .filter((line) => line && !line.startsWith('#'));
    expect(masterEntries).toEqual(['360p/index.m3u8']);

    const rendition = await request.get(
      `${API_URL}/jobs/${job.id}/hls/360p/index.m3u8`,
    );
    expect(rendition.status()).toBe(200);
    const segments = (await rendition.text())
      .split('\n')
      .filter((line) => line && !line.startsWith('#'));
    expect(segments.length).toBeGreaterThan(0);
    await withPlainRequest(async (plain) => {
      for (const segment of segments) {
        expect(segment).toMatch(/^https:\/\/.+\/segment_\d{5}\.ts\?/);
        expect((await plain.get(segment)).status()).toBe(200);
      }
    });

    const approved = await approveJob(request, job.id);
    expect(approved.status).toBe('succeeded');
    expect(approved.completedAt).not.toBeNull();
    expect(approved.review).toMatchObject({ decision: 'approve', note: null });
    expect(statuses(approved).qc_review).toBe('succeeded');
  });

  test('an audio-only file gets an audio preview, with no thumbnail or stream', async ({
    request,
  }) => {
    const job = await processed(request, 'tone.m4a', 'audio/mp4');

    expect(statuses(job)).toMatchObject({
      thumbnail: 'skipped',
      preview: 'succeeded',
      captions: 'skipped',
      hls_360p: 'skipped',
      hls_720p: 'skipped',
      hls_1080p: 'skipped',
      hls_playlist: 'skipped',
    });
    expect(job.outputs.thumbnailUrl).toBeNull();
    expect(job.outputs.hlsMasterPath).toBeNull();
    expect(job.outputs.preview?.contentType).toBe('audio/mp4');
    await withPlainRequest(async (plain) => {
      const preview = await plain.get(job.outputs.preview!.url);
      expect(preview.status()).toBe(200);
      expect(preview.headers()['content-type']).toBe('audio/mp4');
    });
    expect(
      (await request.get(`${API_URL}/jobs/${job.id}/hls/master.m3u8`)).status(),
    ).toBe(404);

    expect((await approveJob(request, job.id)).status).toBe('succeeded');
  });

  test('a file that is not media fails at probe and skips every later step', async ({
    request,
  }) => {
    const id = await uploadFixture(request, 'not-media.mp4', 'video/mp4');

    const job = await waitForFinalJobDetail(request, id);

    expect(job.status).toBe('failed');
    expect(job.errorMessage).toBe(
      'probe: Unsupported media: no audio or video stream found',
    );
    const failedProbe = job.steps.find((s) => s.name === 'probe');
    expect(failedProbe?.errorMessage).toBe(
      'Unsupported media: no audio or video stream found',
    );
    expect(statuses(job)).toEqual({
      promote: 'succeeded',
      probe: 'failed',
      thumbnail: 'skipped',
      preview: 'skipped',
      captions: 'skipped',
      hls_360p: 'skipped',
      hls_720p: 'skipped',
      hls_1080p: 'skipped',
      hls_playlist: 'skipped',
      qc_review: 'skipped',
    });
    expect(job.outputs).toEqual({
      thumbnailUrl: null,
      preview: null,
      hlsMasterPath: null,
      captions: null,
    });
  });

  test('GET /jobs/:id answers 404 for an unknown job and 401 without a token', async ({
    request,
  }) => {
    expect(
      (await request.get(`${API_URL}/jobs/${randomUUID()}`)).status(),
    ).toBe(404);
    await withPlainRequest(async (plain) => {
      expect(
        (await plain.get(`${API_URL}/jobs/${randomUUID()}`)).status(),
      ).toBe(401);
    });
  });
});

test.describe('Review (API)', () => {
  test('a rejection needs a note; with one, the job is rejected and keeps its outputs; a second decision gets 409', async ({
    request,
  }) => {
    const job = await processed(request, 'clip.mp4', 'video/mp4');

    const noNote = await postReview(request, job.id, { decision: 'reject' });
    expect(noNote.status()).toBe(400);
    expect((await getJob(request, job.id)).status).toBe('awaiting_review');

    const rejected = await rejectJob(request, job.id, 'Audio out of sync');
    expect(rejected.status).toBe('rejected');
    expect(rejected.completedAt).not.toBeNull();
    expect(rejected.review).toMatchObject({
      decision: 'reject',
      note: 'Audio out of sync',
    });
    expect(rejected.outputs.thumbnailUrl).not.toBeNull();
    expect(rejected.outputs.hlsMasterPath).not.toBeNull();
    await withPlainRequest(async (plain) => {
      expect((await plain.get(rejected.outputs.preview!.url)).status()).toBe(
        200,
      );
    });

    const again = await postReview(request, job.id, { decision: 'approve' });
    expect(again.status()).toBe(409);
    expect((await getJob(request, job.id)).status).toBe('rejected');
  });

  test('a decision on a job that is still running gets 409', async ({
    request,
    db,
  }) => {
    // A row with no review gate open, inserted directly so the test cannot
    // race the worker to awaiting_review.
    const id = randomUUID();
    await db.insert(jobs).values({
      id,
      status: 'running',
      sourceKey: uploadKey(id),
      sourceFilename: 'clip.mp4',
      sourceSizeBytes: 10,
      sourceContentType: 'video/mp4',
    });

    const res = await postReview(request, id, { decision: 'approve' });

    expect(res.status()).toBe(409);
    expect((await getJob(request, id)).status).toBe('running');
  });

  test('a decision without a token gets 401', async () => {
    await withPlainRequest(async (plain) => {
      const res = await plain.post(`${API_URL}/jobs/${randomUUID()}/review`, {
        data: { decision: 'approve' },
      });
      expect(res.status()).toBe(401);
    });
  });
});

/** Plays a media element muted and resolves once its time has moved. */
async function expectPlays(page: Page, testId: string): Promise<void> {
  const element = page.getByTestId(testId);
  await expect(element).toBeVisible();
  await element.evaluate(async (media: HTMLMediaElement) => {
    media.muted = true;
    await media.play();
  });
  await expect
    .poll(() =>
      element.evaluate((media: HTMLMediaElement) => media.currentTime),
    )
    .toBeGreaterThan(0);
}

test.describe('Job page', () => {
  test('draws every step and follows the job to succeeded without a reload', async ({
    page,
    request,
  }) => {
    const id = await uploadFixture(request, 'clip.mp4', 'video/mp4');
    await waitForJobDetail(request, id, [
      'queued',
      'running',
      'awaiting_review',
    ]);
    await page.goto(`/jobs/${id}`);

    const graph = page.getByTestId('job-graph');
    for (const name of STEP_NAMES) {
      await expect(graph.getByTestId(`step-node-${name}`)).toBeVisible();
    }
    await expect(page.getByTestId('job-status')).toHaveText('awaiting review', {
      timeout: FINAL_STATUS_TIMEOUT_MS,
    });
    await expect(graph.getByTestId('step-status-hls_720p')).toHaveText(
      'skipped',
    );

    // Approved elsewhere: the open page picks it up without a reload.
    await approveJob(request, id);
    await expect(page.getByTestId('job-status')).toHaveText('succeeded');
    await expect(graph.getByTestId('step-status-qc_review')).toHaveText(
      'succeeded',
    );
  });

  test('shows the thumbnail and plays the preview and the stream', async ({
    page,
    request,
  }) => {
    const job = await processed(request, 'clip.mp4', 'video/mp4');
    await approveJob(request, job.id);
    await page.goto(`/jobs/${job.id}`);

    const thumbnail = page.getByTestId('job-thumbnail');
    await expect(thumbnail).toBeVisible();
    await expect
      .poll(() =>
        thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBe(320);
    await expectPlays(page, 'job-preview');
    await expectPlays(page, 'job-hls-player');
    await expect(page.getByTestId('job-hls-error')).toHaveCount(0);
  });

  test('says when a job does not exist', async ({ page }) => {
    await page.goto(`/jobs/${randomUUID()}`);
    await expect(page.getByTestId('job-not-found')).toHaveText('Job not found');
  });

  test('a signed-out visitor returns to the job page after signing in', async ({
    browser,
    account,
    request,
  }) => {
    const id = await uploadFixture(request, 'clip.mp4', 'video/mp4');
    // The job exists once its upload event is handled.
    await waitForJobDetail(request, id, [
      'queued',
      'running',
      'awaiting_review',
    ]);
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(`/jobs/${id}`);
      await submitSignIn(page, account.email, account.password);
      await expect(page).toHaveURL(`/jobs/${id}`);
      await expect(page.getByTestId('job-graph')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('the review panel: watch, then approve', async ({ page, request }) => {
    const job = await processed(request, 'clip.mp4', 'video/mp4');
    await page.goto(`/jobs/${job.id}`);

    const panel = page.getByTestId('review-panel');
    await expectPlays(page, 'job-hls-player');
    await panel.getByRole('button', { name: 'Approve' }).click();

    await expect(page.getByTestId('job-status')).toHaveText('succeeded');
    await expect(page.getByTestId('review-result')).toContainText('Approved');
    await expect(panel).toHaveCount(0);
  });

  test('the review panel: a rejection needs a note, then is recorded with it', async ({
    page,
    request,
  }) => {
    const job = await processed(request, 'clip.mp4', 'video/mp4');
    const reviews: string[] = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().endsWith('/review')) {
        reviews.push(req.url());
      }
    });
    await page.goto(`/jobs/${job.id}`);

    const panel = page.getByTestId('review-panel');
    await panel.getByRole('button', { name: 'Reject' }).click();
    await expect(panel.getByTestId('review-note-error')).toHaveText(
      'A note is required to reject',
    );
    expect(reviews).toEqual([]);
    await expect(page.getByTestId('job-status')).toHaveText('awaiting review');

    await panel
      .getByLabel('Note (required to reject)')
      .fill('Audio out of sync');
    await panel.getByRole('button', { name: 'Reject' }).click();

    await expect(page.getByTestId('job-status')).toHaveText('rejected');
    await expect(page.getByTestId('review-result')).toContainText('Rejected');
    await expect(page.getByTestId('review-result-note')).toHaveText(
      'Audio out of sync',
    );
  });
});
