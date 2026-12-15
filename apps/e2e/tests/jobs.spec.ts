import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/auth.fixture.js';
import {
  FINAL_STATUS_TIMEOUT_MS,
  listJobs,
  listJobsPage,
  readFixture,
  uploadFixture,
} from '../fixtures/uploads.js';

/** Picks `file` in the upload form and submits it. */
async function uploadThroughForm(
  page: Page,
  file: { name: string; mimeType: string; buffer: Buffer },
): Promise<void> {
  await page.getByLabel('Audio or video file').setInputFiles(file);
  await page.getByRole('button', { name: 'Upload' }).click();
}

/** The table row for the job whose source file is `filename`. */
function rowFor(page: Page, filename: string) {
  return page.getByTestId(/^job-row-/).filter({ hasText: filename });
}

test.describe('Jobs page', () => {
  test('shows the empty state when there are no jobs', async ({ page }) => {
    await page.goto('/jobs');
    await expect(page.getByTestId('empty-jobs')).toBeVisible();
  });

  test('an uploaded video reaches awaiting review with its metadata, without a reload', async ({
    page,
  }) => {
    await page.goto('/jobs');
    await expect(page.getByTestId('empty-jobs')).toBeVisible();

    await uploadThroughForm(page, {
      name: 'clip.mp4',
      mimeType: 'video/mp4',
      buffer: await readFixture('clip.mp4'),
    });
    await expect(
      page.getByText('Uploaded clip.mp4, processing will start shortly'),
    ).toBeVisible();

    const row = rowFor(page, 'clip.mp4');
    await expect(row.getByTestId(/^job-status-/)).toHaveText(
      'awaiting review',
      {
        timeout: FINAL_STATUS_TIMEOUT_MS,
      },
    );
    await expect(row.getByTestId(/^job-metadata-/)).toHaveText(
      '0:01 · 320x240 · h264 / aac',
    );
    await expect(row).toContainText('10.4 KB');
  });

  test('an audio-only file reaches awaiting review with no video', async ({
    page,
  }) => {
    await page.goto('/jobs');

    await uploadThroughForm(page, {
      name: 'tone.m4a',
      mimeType: 'audio/mp4',
      buffer: await readFixture('tone.m4a'),
    });

    const row = rowFor(page, 'tone.m4a');
    await expect(row.getByTestId(/^job-status-/)).toHaveText(
      'awaiting review',
      {
        timeout: FINAL_STATUS_TIMEOUT_MS,
      },
    );
    await expect(row.getByTestId(/^job-metadata-/)).toHaveText(
      '0:01 · audio · aac',
    );
  });

  test('rejects a file that is not audio or video in the browser', async ({
    page,
    request,
  }) => {
    const uploadRequests: string[] = [];
    page.on('request', (req) => {
      if (
        req.method() === 'POST' &&
        new URL(req.url()).pathname === '/uploads'
      ) {
        uploadRequests.push(req.url());
      }
    });
    await page.goto('/jobs');

    await page.getByLabel('Audio or video file').setInputFiles({
      name: 'report.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4 not really'),
    });

    await expect(page.getByRole('alert')).toHaveText(
      'Only audio and video files are accepted',
    );
    await expect(page.getByRole('button', { name: 'Upload' })).toBeDisabled();
    expect(uploadRequests).toEqual([]);
    expect(await listJobs(request)).toEqual([]);
  });

  test('a failed job shows its error', async ({ page }) => {
    await page.goto('/jobs');

    // A text file declared as video passes the browser check; the worker
    // finds no audio or video stream.
    await uploadThroughForm(page, {
      name: 'fake video.mp4',
      mimeType: 'video/mp4',
      buffer: await readFixture('not-media.mp4'),
    });

    const row = rowFor(page, 'fake video.mp4');
    await expect(row.getByTestId(/^job-status-/)).toHaveText('failed', {
      timeout: FINAL_STATUS_TIMEOUT_MS,
    });
    await expect(page.getByTestId(/^job-error-/)).toHaveText(
      'probe: Unsupported media: no audio or video stream found',
    );
  });

  test('jobs have no controls to retry, cancel or change them, only a link to the job page', async ({
    page,
    request,
  }) => {
    const jobId = await uploadFixture(request, 'clip.mp4', 'video/mp4');
    await page.goto('/jobs');

    const table = page.getByTestId('job-table');
    await expect(table.getByTestId(/^job-row-/)).toHaveCount(1, {
      timeout: FINAL_STATUS_TIMEOUT_MS,
    });
    await expect(table.getByRole('button')).toHaveCount(0);
    const links = table.getByRole('link');
    await expect(links).toHaveCount(1);
    await expect(links).toHaveAttribute('href', `/jobs/${jobId}`);
    await expect(table.locator('input, select, textarea')).toHaveCount(0);
  });
});

test.describe('GET /jobs paging', () => {
  test('pages through every job, one at a time, ending with a null cursor', async ({
    request,
  }) => {
    // Jobs are created as upload events arrive, in either order.
    const ids = [
      await uploadFixture(request, 'clip.mp4', 'video/mp4'),
      await uploadFixture(request, 'tone.m4a', 'audio/mp4'),
    ];
    await expect.poll(async () => (await listJobs(request)).length).toBe(2);

    const first = await listJobsPage(request, { limit: 1 });
    expect(first.jobs).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = await listJobsPage(request, {
      limit: 1,
      cursor: first.nextCursor!,
    });
    expect(second.jobs).toHaveLength(1);
    expect(second.nextCursor).toBeNull();

    const paged = [...first.jobs, ...second.jobs];
    expect(paged.map((j) => j.id).sort()).toEqual(ids.sort());
    expect(paged[0]!.createdAt >= paged[1]!.createdAt).toBe(true);
  });
});
