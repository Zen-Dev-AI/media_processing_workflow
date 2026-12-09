import { MAX_UPLOAD_BYTES } from '@repo/contracts/uploads';
import { expect, test } from '../fixtures/auth.fixture.js';
import {
  listJobs,
  postToStorage,
  readFixture,
  requestUpload,
  sendUploadEvent,
  approveJob,
  uploadFixture,
  waitForProcessedJob,
} from '../fixtures/uploads.js';
import { API_URL } from '../setup/env.js';

/**
 * How long to wait before concluding an event created no job. The D12 spike
 * measured S3 -> SQS delivery on the real stage at 0.3-1.3 s (median 0.8 s)
 * over 20 uploads, and the consumer long-polls, so a real event is handled
 * well within this (about 4x the slowest delivery).
 */
const NO_JOB_WAIT_MS = 5_000;

test.describe('Uploads and ingestion (API)', () => {
  test('an uploaded video becomes a job that awaits review with its metadata, then succeeds once approved', async ({
    request,
  }) => {
    const jobId = await uploadFixture(
      request,
      'clip.mp4',
      'video/mp4',
      'my clip ü.mp4',
    );

    // Parsed with JobListResponseSchema inside listJobs.
    const job = await waitForProcessedJob(request, jobId);
    expect(job.status).toBe('awaiting_review');
    expect(job.errorMessage).toBeNull();
    expect(job.source).toEqual({
      filename: 'my clip ü.mp4',
      sizeBytes: (await readFixture('clip.mp4')).length,
      contentType: 'video/mp4',
    });
    expect(job.metadata).toMatchObject({
      container: { formatName: 'mov,mp4,m4a,3gp,3g2,mj2', durationSeconds: 1 },
      video: { codec: 'h264', width: 320, height: 240, frameRate: 25 },
      audio: { codec: 'aac', channels: 1, sampleRate: 44100 },
    });

    expect((await approveJob(request, jobId)).status).toBe('succeeded');
  });

  test('a file that is not audio or video fails as unsupported media', async ({
    request,
  }) => {
    const jobId = await uploadFixture(request, 'not-media.mp4', 'video/mp4');

    const job = await waitForProcessedJob(request, jobId);
    expect(job.status).toBe('failed');
    expect(job.errorMessage).toBe(
      'probe: Unsupported media: no audio or video stream found',
    );
    expect(job.metadata).toBeNull();
  });

  test.describe('POST /uploads validation', () => {
    const valid = {
      filename: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes: 1,
    };

    for (const [name, body] of [
      [
        'a non-media content type',
        { ...valid, contentType: 'application/pdf' },
      ],
      ['a size over the limit', { ...valid, sizeBytes: MAX_UPLOAD_BYTES + 1 }],
      ['an empty file', { ...valid, sizeBytes: 0 }],
      ['a blank filename', { ...valid, filename: '   ' }],
      ['a missing field', { filename: 'clip.mp4', contentType: 'video/mp4' }],
    ] as const) {
      test(`rejects ${name} with 400`, async ({ request }) => {
        const res = await request.post(`${API_URL}/uploads`, { data: body });
        expect(res.status()).toBe(400);
      });
    }
  });

  test('storage enforces the upload permission and no job appears', async ({
    request,
  }) => {
    const clip = await readFixture('clip.mp4');

    // A different content type than the one the permission was signed for.
    const typed = await requestUpload(request, {
      filename: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes: clip.length,
    });
    expect(
      await postToStorage(
        typed.upload,
        { name: 'clip.mp4', mimeType: 'video/webm', buffer: clip },
        { 'Content-Type': 'video/webm' },
      ),
    ).toBeGreaterThanOrEqual(400);

    // A larger file than the size the permission was signed for.
    const sized = await requestUpload(request, {
      filename: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes: 100,
    });
    expect(
      await postToStorage(sized.upload, {
        name: 'clip.mp4',
        mimeType: 'video/mp4',
        buffer: clip,
      }),
    ).toBeGreaterThanOrEqual(400);

    await new Promise((resolve) => setTimeout(resolve, NO_JOB_WAIT_MS));
    expect(await listJobs(request)).toEqual([]);
  });

  test('a duplicated upload event creates one job', async ({ request }) => {
    const jobId = await uploadFixture(request, 'clip.mp4', 'video/mp4');
    // Storage already sent one event; send the same one twice more.
    await sendUploadEvent(jobId);
    await sendUploadEvent(jobId);

    const job = await waitForProcessedJob(request, jobId);
    expect(job.status).toBe('awaiting_review');

    // Give the extra events time to be handled, then check nothing changed.
    await new Promise((resolve) => setTimeout(resolve, NO_JOB_WAIT_MS));
    const jobs = await listJobs(request);
    expect(jobs.map((j) => j.id)).toEqual([jobId]);
    expect(jobs[0]?.status).toBe('awaiting_review');
  });

  test('an event for an upload that never happened creates no job', async ({
    request,
  }) => {
    await sendUploadEvent('6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b');

    await new Promise((resolve) => setTimeout(resolve, NO_JOB_WAIT_MS));
    expect(await listJobs(request)).toEqual([]);
  });
});
