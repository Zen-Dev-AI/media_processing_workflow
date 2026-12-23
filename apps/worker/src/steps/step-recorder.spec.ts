import { createTestDb, type TestDb } from '@repo/db/testing';
import { getSteps, insertJob, insertSteps } from '../activities/job.factory.js';
import { StepRecorder } from './step-recorder.js';

async function stepOf(testDb: TestDb, jobId: string, name: string) {
  return (await getSteps(testDb.db, jobId)).find((s) => s.name === name)!;
}

describe('StepRecorder (real SQL on PGlite)', () => {
  let testDb: TestDb;
  let recorder: StepRecorder;

  beforeAll(async () => {
    testDb = await createTestDb();
    recorder = new StepRecorder(testDb.db);
  });

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  async function runningJob() {
    const job = await insertJob(testDb.db, 'running');
    await insertSteps(testDb.db, job.id);
    return job.id;
  }

  it('records the attempt while running, then success', async () => {
    const jobId = await runningJob();

    const result = await recorder.run(
      jobId,
      'thumbnail',
      { attempt: 1 },
      async () => {
        expect(await stepOf(testDb, jobId, 'thumbnail')).toMatchObject({
          status: 'running',
          attempt: 1,
        });
        return 'done';
      },
    );

    expect(result).toBe('done');
    const step = await stepOf(testDb, jobId, 'thumbnail');
    expect(step).toMatchObject({
      status: 'succeeded',
      attempt: 1,
      progress: null,
      errorMessage: null,
    });
    expect(step.startedAt).toBeInstanceOf(Date);
    expect(step.completedAt).toBeInstanceOf(Date);
  });

  it('records each attempt and its error, keeps it on the next attempt, and clears it on success', async () => {
    const jobId = await runningJob();

    await expect(
      recorder.run(jobId, 'preview', { attempt: 1 }, async () => {
        throw new Error('Transcoding failed');
      }),
    ).rejects.toThrow('Transcoding failed');
    const failed = await stepOf(testDb, jobId, 'preview');
    // Still running: only the workflow knows whether another attempt follows.
    expect(failed).toMatchObject({
      status: 'running',
      attempt: 1,
      errorMessage: 'Transcoding failed',
    });

    let seenOnRetry: unknown;
    await recorder.run(jobId, 'preview', { attempt: 2 }, async () => {
      seenOnRetry = await stepOf(testDb, jobId, 'preview');
    });

    expect(seenOnRetry).toMatchObject({
      status: 'running',
      attempt: 2,
      errorMessage: 'Transcoding failed',
      startedAt: failed.startedAt,
    });
    expect(await stepOf(testDb, jobId, 'preview')).toMatchObject({
      status: 'succeeded',
      attempt: 2,
      errorMessage: null,
    });
  });

  it('records progress for transcode steps, ending at 100', async () => {
    const jobId = await runningJob();

    await recorder.run(
      jobId,
      'hls_360p',
      { attempt: 1, reportsProgress: true },
      async () => {
        expect((await stepOf(testDb, jobId, 'hls_360p')).progress).toBe(0);
        await recorder.recordProgress(jobId, 'hls_360p', 42.7);
        expect((await stepOf(testDb, jobId, 'hls_360p')).progress).toBe(42);
      },
    );

    expect((await stepOf(testDb, jobId, 'hls_360p')).progress).toBe(100);
  });

  it('keeps a step running between start and finish', async () => {
    const jobId = await runningJob();

    await recorder.start(jobId, 'captions', { attempt: 1 }, async () => {});
    const started = await stepOf(testDb, jobId, 'captions');
    expect(started).toMatchObject({ status: 'running', completedAt: null });

    await expect(
      recorder.finish(jobId, 'captions', async () => {
        throw new Error('Could not store the captions');
      }),
    ).rejects.toThrow();
    expect(await stepOf(testDb, jobId, 'captions')).toMatchObject({
      status: 'running',
      errorMessage: 'Could not store the captions',
    });

    await recorder.finish(jobId, 'captions', async () => {});
    expect(await stepOf(testDb, jobId, 'captions')).toMatchObject({
      status: 'succeeded',
      attempt: 1,
      startedAt: started.startedAt,
      errorMessage: null,
    });
  });

  it('ignores progress for a step that is not running', async () => {
    const jobId = await runningJob();

    await recorder.recordProgress(jobId, 'hls_360p', 50);

    expect((await stepOf(testDb, jobId, 'hls_360p')).progress).toBeNull();
  });

  it.each(['succeeded', 'failed', 'skipped'] as const)(
    'never changes a %s step',
    async (status) => {
      const job = await insertJob(testDb.db, 'running');
      await insertSteps(testDb.db, job.id, { thumbnail: status });
      const before = await getSteps(testDb.db, job.id);

      await recorder.run(job.id, 'thumbnail', { attempt: 3 }, async () => {});

      expect(await getSteps(testDb.db, job.id)).toEqual(before);
    },
  );

  it.each(['succeeded', 'rejected', 'failed'] as const)(
    'never changes a step of a %s job (a late retry)',
    async (status) => {
      const job = await insertJob(testDb.db, status);
      await insertSteps(testDb.db, job.id, { preview: 'running' });
      const before = await getSteps(testDb.db, job.id);

      await expect(
        recorder.run(job.id, 'preview', { attempt: 2 }, async () => {
          throw new Error('late');
        }),
      ).rejects.toThrow('late');
      await recorder.recordProgress(job.id, 'preview', 10);

      expect(await getSteps(testDb.db, job.id)).toEqual(before);
    },
  );
});
