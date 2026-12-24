import { JOB_ERROR_MESSAGE_MAX_LENGTH, STEP_NAMES } from '@repo/contracts';
import type { MediaMetadata } from '@repo/contracts/uploads';
import { createTestDb, type TestDb } from '@repo/db/testing';
import {
  getJob,
  getSteps,
  insertJob,
  insertSteps,
  insertUser,
} from './job.factory.js';
import { JobStatusActivities } from './job-status.activities.js';

describe('JobStatusActivities (real SQL on PGlite)', () => {
  let testDb: TestDb;
  let activities: JobStatusActivities;

  beforeAll(async () => {
    testDb = await createTestDb();
    activities = new JobStatusActivities(testDb.db);
  });

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  describe('markStepSucceeded', () => {
    const METADATA: MediaMetadata = {
      container: { formatName: 'mp3', durationSeconds: 1, bitRate: 1 },
      video: null,
      audio: { codec: 'mp3', channels: 1, sampleRate: 44_100 },
    };
    const step = async (jobId: string, name: string) =>
      (await getSteps(testDb.db, jobId)).find((s) => s.name === name)!;

    it('ends a running step, clearing its last error', async () => {
      const job = await insertJob(testDb.db, 'running');
      await insertSteps(testDb.db, job.id, { preview: 'running' });

      await activities.markStepSucceeded(job.id, 'preview', { attempt: 2 });

      const after = await step(job.id, 'preview');
      expect(after).toMatchObject({
        status: 'succeeded',
        attempt: 2,
        progress: 100,
        errorMessage: null,
      });
      expect(after.completedAt).toBeInstanceOf(Date);
    });

    it('fills in a start that was never recorded', async () => {
      const job = await insertJob(testDb.db, 'running');
      await insertSteps(testDb.db, job.id);
      const startedAt = '2026-12-24T10:00:00.000Z';

      await activities.markStepSucceeded(job.id, 'thumbnail', {
        attempt: 1,
        startedAt,
      });

      const after = await step(job.id, 'thumbnail');
      expect(after).toMatchObject({ status: 'succeeded', progress: null });
      expect(after.startedAt?.toISOString()).toBe(startedAt);
    });

    it('stores what the step found on the job', async () => {
      const job = await insertJob(testDb.db, 'running');
      await insertSteps(testDb.db, job.id);

      await activities.markStepSucceeded(job.id, 'probe', {
        metadata: METADATA,
      });
      await activities.markStepSucceeded(job.id, 'captions', {
        captionsLanguage: 'en-US',
      });

      expect(await getJob(testDb.db, job.id)).toMatchObject({
        mediaMetadata: METADATA,
        captionsLanguage: 'en-US',
      });
    });

    it('changes nothing when repeated, or once the job has ended', async () => {
      const open = await insertJob(testDb.db, 'running');
      await insertSteps(testDb.db, open.id);
      await activities.markStepSucceeded(open.id, 'promote', { attempt: 1 });
      const ended = await insertJob(testDb.db, 'failed');
      await insertSteps(testDb.db, ended.id, { probe: 'running' });
      const read = () =>
        Promise.all([
          getSteps(testDb.db, open.id),
          getSteps(testDb.db, ended.id),
          getJob(testDb.db, ended.id),
        ]);
      const before = await read();

      await activities.markStepSucceeded(open.id, 'promote', { attempt: 9 });
      await activities.markStepSucceeded(ended.id, 'probe', {
        metadata: METADATA,
      });

      expect(await read()).toEqual(before);
    });
  });

  describe('markRunning', () => {
    it('moves a queued job to running and records startedAt', async () => {
      const job = await insertJob(testDb.db, 'queued');

      await activities.markRunning(job.id);

      const after = await getJob(testDb.db, job.id);
      expect(after.status).toBe('running');
      expect(after.startedAt).toBeInstanceOf(Date);
      expect(after.completedAt).toBeNull();
      expect(after.updatedAt.getTime()).toBeGreaterThanOrEqual(
        job.updatedAt.getTime(),
      );
    });

    it('is a no-op when repeated (activity retry)', async () => {
      const job = await insertJob(testDb.db, 'queued');
      await activities.markRunning(job.id);
      const first = await getJob(testDb.db, job.id);

      await activities.markRunning(job.id);

      expect(await getJob(testDb.db, job.id)).toEqual(first);
    });

    it('does not reopen a failed job (late write)', async () => {
      const job = await insertJob(testDb.db, 'failed', {
        errorMessage: 'Could not start processing',
        completedAt: new Date(),
      });

      await activities.markRunning(job.id);

      expect(await getJob(testDb.db, job.id)).toEqual(job);
    });

    it('creates every step record as pending', async () => {
      const job = await insertJob(testDb.db, 'queued');

      await activities.markRunning(job.id);

      const steps = await getSteps(testDb.db, job.id);
      expect(steps.map((s) => s.name).sort()).toEqual([...STEP_NAMES].sort());
      for (const step of steps) {
        expect(step).toMatchObject({
          status: 'pending',
          attempt: 0,
          progress: null,
          startedAt: null,
          completedAt: null,
          errorMessage: null,
        });
      }
    });

    it('creates the step records once and keeps them on a repeat', async () => {
      const job = await insertJob(testDb.db, 'queued');
      await activities.markRunning(job.id);
      await activities.markStepsSkipped(job.id, ['thumbnail']);

      await activities.markRunning(job.id);

      const steps = await getSteps(testDb.db, job.id);
      expect(steps).toHaveLength(STEP_NAMES.length);
      expect(steps.find((s) => s.name === 'thumbnail')?.status).toBe('skipped');
    });

    it('creates no step records for a final job', async () => {
      const job = await insertJob(testDb.db, 'failed');

      await activities.markRunning(job.id);

      expect(await getSteps(testDb.db, job.id)).toEqual([]);
    });

    it('does not reopen a succeeded job', async () => {
      const job = await insertJob(testDb.db, 'succeeded', {
        completedAt: new Date(),
      });

      await activities.markRunning(job.id);

      expect(await getJob(testDb.db, job.id)).toEqual(job);
    });

    // stop-run-for-ended-job D1: the workflow decides from this whether to go on.
    describe('returns the job status', () => {
      it('returns running for a queued job', async () => {
        const job = await insertJob(testDb.db, 'queued');

        await expect(activities.markRunning(job.id)).resolves.toBe('running');
      });

      it('returns running on a repeat and keeps the step records', async () => {
        const job = await insertJob(testDb.db, 'queued');
        await activities.markRunning(job.id);
        const steps = await getSteps(testDb.db, job.id);

        await expect(activities.markRunning(job.id)).resolves.toBe('running');

        expect(await getSteps(testDb.db, job.id)).toEqual(steps);
      });

      it('returns failed for a job the API marked failed, and leaves it as it is', async () => {
        const job = await insertJob(testDb.db, 'failed', {
          errorMessage: 'Could not start processing',
          completedAt: new Date(),
        });

        await expect(activities.markRunning(job.id)).resolves.toBe('failed');

        expect(await getJob(testDb.db, job.id)).toEqual(job);
        expect(await getSteps(testDb.db, job.id)).toEqual([]);
      });

      it('returns null for an unknown job', async () => {
        await expect(
          activities.markRunning('00000000-0000-4000-8000-000000000000'),
        ).resolves.toBeNull();
      });
    });
  });

  describe('markFailed', () => {
    it.each(['queued', 'running', 'awaiting_review'] as const)(
      'moves a %s job to failed with its error message',
      async (status) => {
        const job = await insertJob(testDb.db, status);

        await activities.markFailed(job.id, 'Simulated processing failure');

        const after = await getJob(testDb.db, job.id);
        expect(after.status).toBe('failed');
        expect(after.errorMessage).toBe('Simulated processing failure');
        expect(after.completedAt).toBeInstanceOf(Date);
      },
    );

    it.each(['succeeded', 'rejected'] as const)(
      'does not overwrite a %s job',
      async (status) => {
        const job = await insertJob(testDb.db, status, {
          completedAt: new Date(),
        });

        await activities.markFailed(job.id, 'late failure');

        expect(await getJob(testDb.db, job.id)).toEqual(job);
      },
    );

    it('keeps the first error when repeated', async () => {
      const job = await insertJob(testDb.db, 'running');
      await activities.markFailed(job.id, 'first error');
      const first = await getJob(testDb.db, job.id);

      await activities.markFailed(job.id, 'second error');

      expect(await getJob(testDb.db, job.id)).toEqual(first);
    });

    it('stores a single safe line, not a stack trace', async () => {
      const job = await insertJob(testDb.db, 'running');
      const error = new Error('Transcode failed');

      await activities.markFailed(job.id, error.stack ?? '');

      const after = await getJob(testDb.db, job.id);
      expect(after.errorMessage).toBe('Error: Transcode failed');
    });

    it('truncates long messages to the contract maximum', async () => {
      const job = await insertJob(testDb.db, 'running');

      await activities.markFailed(job.id, 'x'.repeat(2000));

      const after = await getJob(testDb.db, job.id);
      expect(after.errorMessage).toHaveLength(JOB_ERROR_MESSAGE_MAX_LENGTH);
    });
  });

  describe('the review gate', () => {
    async function runningJobWithSteps() {
      const job = await insertJob(testDb.db, 'running');
      await insertSteps(testDb.db, job.id);
      return job;
    }

    it('markAwaitingReview waits for review with qc_review running', async () => {
      const job = await runningJobWithSteps();

      await activities.markAwaitingReview(job.id);

      const after = await getJob(testDb.db, job.id);
      expect(after.status).toBe('awaiting_review');
      expect(after.completedAt).toBeNull();
      const qc = (await getSteps(testDb.db, job.id)).find(
        (s) => s.name === 'qc_review',
      );
      expect(qc).toMatchObject({ status: 'running', attempt: 1 });
      expect(qc?.startedAt).toBeInstanceOf(Date);
    });

    it('markReviewed approves: job succeeded, qc_review succeeded', async () => {
      const job = await runningJobWithSteps();
      await activities.markAwaitingReview(job.id);
      const reviewer = await insertUser(testDb.db);

      await activities.markReviewed(job.id, {
        decision: 'approve',
        note: null,
        reviewerId: reviewer,
      });

      const after = await getJob(testDb.db, job.id);
      expect(after).toMatchObject({
        status: 'succeeded',
        reviewDecision: 'approve',
        reviewNote: null,
        reviewedBy: reviewer,
        errorMessage: null,
      });
      expect(after.reviewedAt).toBeInstanceOf(Date);
      expect(after.completedAt).toBeInstanceOf(Date);
      const qc = (await getSteps(testDb.db, job.id)).find(
        (s) => s.name === 'qc_review',
      );
      expect(qc).toMatchObject({ status: 'succeeded', errorMessage: null });
      expect(qc?.completedAt).toBeInstanceOf(Date);
    });

    it('markReviewed rejects: job rejected with the note, qc_review failed', async () => {
      const job = await runningJobWithSteps();
      await activities.markAwaitingReview(job.id);
      const reviewer = await insertUser(testDb.db);

      await activities.markReviewed(job.id, {
        decision: 'reject',
        note: 'Audio out of sync',
        reviewerId: reviewer,
      });

      const after = await getJob(testDb.db, job.id);
      expect(after).toMatchObject({
        status: 'rejected',
        reviewDecision: 'reject',
        reviewNote: 'Audio out of sync',
        errorMessage: null,
      });
      const qc = (await getSteps(testDb.db, job.id)).find(
        (s) => s.name === 'qc_review',
      );
      expect(qc).toMatchObject({
        status: 'failed',
        errorMessage: 'Rejected: Audio out of sync',
      });
    });

    it('markReviewed keeps the first decision', async () => {
      const job = await runningJobWithSteps();
      await activities.markAwaitingReview(job.id);
      const reviewer = await insertUser(testDb.db);
      await activities.markReviewed(job.id, {
        decision: 'approve',
        note: null,
        reviewerId: reviewer,
      });
      const first = await getJob(testDb.db, job.id);
      const firstSteps = await getSteps(testDb.db, job.id);

      await activities.markReviewed(job.id, {
        decision: 'reject',
        note: 'Too late',
        reviewerId: reviewer,
      });

      expect(await getJob(testDb.db, job.id)).toEqual(first);
      expect(await getSteps(testDb.db, job.id)).toEqual(firstSteps);
    });

    it('markReviewed does nothing to a job that is still running', async () => {
      const job = await runningJobWithSteps();
      const reviewer = await insertUser(testDb.db);

      await activities.markReviewed(job.id, {
        decision: 'approve',
        note: null,
        reviewerId: reviewer,
      });

      expect((await getJob(testDb.db, job.id)).status).toBe('running');
    });

    it('markAwaitingReview does not reopen a failed job', async () => {
      const job = await runningJobWithSteps();
      await activities.markFailed(job.id, 'thumbnail: failed');

      await activities.markAwaitingReview(job.id);

      expect((await getJob(testDb.db, job.id)).status).toBe('failed');
      expect(
        (await getSteps(testDb.db, job.id)).find((s) => s.name === 'qc_review')
          ?.status,
      ).toBe('pending');
    });
  });

  describe('step writes from the workflow', () => {
    it('markStepFailed fails a running step with a safe message', async () => {
      const job = await insertJob(testDb.db, 'running');
      await insertSteps(testDb.db, job.id, { preview: 'running' });

      await activities.markStepFailed(
        job.id,
        'preview',
        'Transcoding failed\n  at x',
      );

      const preview = (await getSteps(testDb.db, job.id)).find(
        (s) => s.name === 'preview',
      );
      expect(preview).toMatchObject({
        status: 'failed',
        errorMessage: 'Transcoding failed',
      });
      expect(preview?.completedAt).toBeInstanceOf(Date);
    });

    it('markStepsSkipped skips only pending steps', async () => {
      const job = await insertJob(testDb.db, 'running');
      await insertSteps(testDb.db, job.id, { thumbnail: 'succeeded' });

      await activities.markStepsSkipped(job.id, ['thumbnail', 'hls_1080p']);

      const steps = await getSteps(testDb.db, job.id);
      expect(steps.find((s) => s.name === 'thumbnail')?.status).toBe(
        'succeeded',
      );
      expect(steps.find((s) => s.name === 'hls_1080p')?.status).toBe('skipped');
    });

    it.each(['succeeded', 'failed', 'skipped'] as const)(
      'never changes a %s step',
      async (status) => {
        const job = await insertJob(testDb.db, 'running');
        await insertSteps(testDb.db, job.id, { preview: status });
        const before = await getSteps(testDb.db, job.id);

        await activities.markStepFailed(job.id, 'preview', 'late failure');
        await activities.markStepsSkipped(job.id, ['preview']);

        expect(await getSteps(testDb.db, job.id)).toEqual(before);
      },
    );

    it.each(['succeeded', 'rejected', 'failed'] as const)(
      'never changes a step of a %s job',
      async (status) => {
        const job = await insertJob(testDb.db, status);
        await insertSteps(testDb.db, job.id, { preview: 'running' });
        const before = await getSteps(testDb.db, job.id);

        await activities.markStepFailed(job.id, 'preview', 'late failure');
        await activities.markStepsSkipped(job.id, ['hls_720p']);

        expect(await getSteps(testDb.db, job.id)).toEqual(before);
      },
    );
  });
});
