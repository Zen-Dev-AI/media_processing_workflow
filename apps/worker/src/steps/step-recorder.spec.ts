import { createServer, type Server } from 'node:net';
import { createDb, type DbConnection, isDependencyUnavailable } from '@repo/db';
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

    const { result, stepAttempt } = await recorder.run(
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
    expect(stepAttempt).toEqual({ attempt: 1, startedAt: expect.any(String) });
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

    await recorder.run(jobId, 'hls_360p', { attempt: 1 }, async () => {
      expect((await stepOf(testDb, jobId, 'hls_360p')).progress).toBe(0);
      await recorder.recordProgress(jobId, 'hls_360p', 42.7);
      expect((await stepOf(testDb, jobId, 'hls_360p')).progress).toBe(42);
    });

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

  it('leaves the success to the workflow when told to', async () => {
    const jobId = await runningJob();
    const byWorkflow = { workflowRecordsSuccess: true } as const;

    await recorder.run(
      jobId,
      'preview',
      { attempt: 1, ...byWorkflow },
      async () => {},
    );
    await recorder.start(jobId, 'captions', { attempt: 1 }, async () => {});
    await recorder.finish(jobId, 'captions', async () => {}, byWorkflow);

    for (const step of ['preview', 'captions']) {
      expect(await stepOf(testDb, jobId, step)).toMatchObject({
        status: 'running',
        completedAt: null,
      });
    }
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

// Spec "Database outages only delay processing": the app's own Postgres
// client, with nothing (or nothing useful) at the other end.
describe('StepRecorder with the database out of reach', () => {
  const JOB_ID = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';
  const byWorkflow = { attempt: 1, workflowRecordsSuccess: true } as const;
  let connection: DbConnection;
  let silent: Server | undefined;

  afterEach(async () => {
    silent?.close();
    silent = undefined;
    await connection.close();
  });

  function recorderAt(port: number): StepRecorder {
    connection = createDb(`postgresql://u:p@127.0.0.1:${port}/db`);
    return new StepRecorder(connection.db);
  }

  it('does the work anyway', async () => {
    const recorder = recorderAt(1);

    const { result } = await recorder.run(
      JOB_ID,
      'preview',
      byWorkflow,
      async () => 'done',
    );

    expect(result).toBe('done');
  });

  it("throws the step's own error, not the database's", async () => {
    const recorder = recorderAt(1);
    const failure = new Error('Unsupported media');

    await expect(
      recorder.run(JOB_ID, 'probe', byWorkflow, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
  });

  it('stops waiting for a database that never answers', async () => {
    const sockets = new Set<{ destroy(): void }>();
    silent = createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => {});
    });
    await new Promise<void>((r) => silent!.listen(0, '127.0.0.1', r));
    const recorder = recorderAt((silent.address() as { port: number }).port);

    const { result } = await recorder.run(
      JOB_ID,
      'preview',
      byWorkflow,
      async () => 'done',
    );

    expect(result).toBe('done');
    for (const socket of sockets) socket.destroy();
  }, 15_000);

  it('still fails the attempt when the step must record its own success', async () => {
    const recorder = recorderAt(1);

    await expect(
      recorder.run(JOB_ID, 'preview', { attempt: 1 }, async () => {}),
    ).rejects.toSatisfy(isDependencyUnavailable);
  });
});
