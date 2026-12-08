import { JOB_ERROR_MESSAGE_MAX_LENGTH } from '@repo/contracts';
import type { MediaMetadata } from '@repo/contracts/uploads';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { getJob, insertJob } from './job.factory.js';
import { JobStatusActivities } from './job-status.activities.js';

const METADATA: MediaMetadata = {
  container: {
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    durationSeconds: 1,
    bitRate: 84832,
  },
  video: { codec: 'h264', width: 320, height: 240, frameRate: 25 },
  audio: { codec: 'aac', channels: 1, sampleRate: 44100 },
};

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

    it('does not reopen a succeeded job', async () => {
      const job = await insertJob(testDb.db, 'succeeded', {
        completedAt: new Date(),
      });

      await activities.markRunning(job.id);

      expect(await getJob(testDb.db, job.id)).toEqual(job);
    });
  });

  describe('markSucceeded', () => {
    it('moves a running job to succeeded and records completedAt', async () => {
      const job = await insertJob(testDb.db, 'running', {
        startedAt: new Date(),
      });

      await activities.markSucceeded(job.id, METADATA);

      const after = await getJob(testDb.db, job.id);
      expect(after.status).toBe('succeeded');
      expect(after.completedAt).toBeInstanceOf(Date);
      expect(after.errorMessage).toBeNull();
    });

    it('stores the media metadata in the same update', async () => {
      const job = await insertJob(testDb.db, 'running');

      await activities.markSucceeded(job.id, METADATA);

      expect((await getJob(testDb.db, job.id)).mediaMetadata).toEqual(METADATA);
    });

    it.each(['queued', 'failed'] as const)(
      'does not write metadata to a %s job',
      async (status) => {
        const job = await insertJob(testDb.db, status);

        await activities.markSucceeded(job.id, METADATA);

        const after = await getJob(testDb.db, job.id);
        expect(after.mediaMetadata).toBeNull();
        expect(after).toEqual(job);
      },
    );

    it('is a no-op when repeated after success', async () => {
      const job = await insertJob(testDb.db, 'running');
      await activities.markSucceeded(job.id, METADATA);
      const first = await getJob(testDb.db, job.id);

      await activities.markSucceeded(job.id, METADATA);

      expect(await getJob(testDb.db, job.id)).toEqual(first);
    });

    it('does not complete a job that never started running', async () => {
      const job = await insertJob(testDb.db, 'queued');

      await activities.markSucceeded(job.id, METADATA);

      expect(await getJob(testDb.db, job.id)).toEqual(job);
    });

    it('does not overwrite a failed job', async () => {
      const job = await insertJob(testDb.db, 'failed', {
        errorMessage: 'Could not start processing',
        completedAt: new Date(),
      });

      await activities.markSucceeded(job.id, METADATA);

      expect(await getJob(testDb.db, job.id)).toEqual(job);
    });
  });

  describe('markFailed', () => {
    it.each(['queued', 'running'] as const)(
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

    it('does not overwrite a succeeded job', async () => {
      const job = await insertJob(testDb.db, 'succeeded', {
        completedAt: new Date(),
      });

      await activities.markFailed(job.id, 'late failure');

      expect(await getJob(testDb.db, job.id)).toEqual(job);
    });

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

  it('ignores unknown job ids', async () => {
    await expect(
      activities.markRunning('00000000-0000-4000-8000-000000000000'),
    ).resolves.toBeUndefined();
  });
});
