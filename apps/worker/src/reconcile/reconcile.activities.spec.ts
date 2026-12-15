import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { ProcessJobResult } from '@repo/contracts/processing';
import type { JobStatus, StepName, StepStatus } from '@repo/contracts';
import { jobs, sql } from '@repo/db';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import {
  getJob,
  getSteps,
  insertJob,
  insertSteps,
} from '../activities/job.factory.js';
import {
  ENDED_UNEXPECTEDLY_MESSAGE,
  RECONCILE_BATCH_SIZE,
  ReconcileActivities,
} from './reconcile.activities.js';

const TASK_QUEUE = 'reconcile-activities-test';

/** Mid-pipeline: probe done, outputs running, the rest pending. */
const MID_RUN: Partial<Record<StepName, StepStatus>> = {
  promote: 'succeeded',
  probe: 'succeeded',
  thumbnail: 'succeeded',
  preview: 'running',
  hls_360p: 'running',
};

describe('ReconcileActivities (time-skipping Temporal, real SQL on PGlite)', () => {
  let env: TestWorkflowEnvironment;
  let worker: Worker;
  let running: Promise<void>;
  let testDb: TestDb;
  let activities: ReconcileActivities;

  beforeAll(async () => {
    Runtime.install({ logger: new DefaultLogger('ERROR') });
    env = await TestWorkflowEnvironment.createTimeSkipping();
    worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: TASK_QUEUE,
      workflowsPath: fileURLToPath(
        new URL('./reconcile-runs.factory.ts', import.meta.url),
      ),
    });
    running = worker.run();
    testDb = await createTestDb();
    activities = new ReconcileActivities(testDb.db, env.client);
  }, 180_000);

  afterAll(async () => {
    worker?.shutdown();
    await running;
    await env?.teardown();
    await testDb?.close();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  async function job(status: JobStatus, steps = MID_RUN) {
    const created = await insertJob(testDb.db, status);
    await insertSteps(testDb.db, created.id, steps);
    return created.id;
  }

  function start(workflow: string, jobId: string, args: unknown[] = []) {
    return env.client.workflow.start(workflow, {
      args,
      workflowId: jobId,
      taskQueue: TASK_QUEUE,
    });
  }

  /**
   * True when the only change since `before` is the reconcile check time,
   * now set (harden-for-growth D1).
   */
  async function checkedOnly(
    jobId: string,
    before: Awaited<ReturnType<typeof snapshot>>,
  ): Promise<boolean> {
    const after = await snapshot(jobId);
    expect(before.job.reconciledAt).toBeNull();
    expect(after.job.reconciledAt).toBeInstanceOf(Date);
    expect({ ...after, job: { ...after.job, reconciledAt: null } }).toEqual(
      before,
    );
    return true;
  }

  async function snapshot(jobId: string) {
    return {
      job: await getJob(testDb.db, jobId),
      steps: await getSteps(testDb.db, jobId),
    };
  }

  it('fails a job whose run was terminated, failing running steps and skipping pending ones', async () => {
    const jobId = await job('running');
    const handle = await start('runsUntilStopped', jobId);
    await handle.terminate('stopped from the Temporal UI');

    expect(await activities.reconcileJob(jobId)).toBe('failed');

    const { job: after, steps } = await snapshot(jobId);
    expect(after.status).toBe('failed');
    expect(after.errorMessage).toBe(ENDED_UNEXPECTEDLY_MESSAGE);
    expect(after.completedAt).toBeInstanceOf(Date);
    const byName = Object.fromEntries(steps.map((s) => [s.name, s]));
    expect(byName.thumbnail?.status).toBe('succeeded');
    for (const name of ['preview', 'hls_360p'] as const) {
      expect(byName[name]).toMatchObject({
        status: 'failed',
        errorMessage: ENDED_UNEXPECTEDLY_MESSAGE,
      });
    }
    for (const name of [
      'hls_720p',
      'hls_1080p',
      'hls_playlist',
      'qc_review',
    ] as const) {
      expect(byName[name]?.status).toBe('skipped');
    }
  }, 60_000);

  it('fails a job with its failed run’s message', async () => {
    const jobId = await job('running');
    const handle = await start('failsWith', jobId, [
      'preview: Transcoding failed',
    ]);
    await handle.result().catch(() => {});

    expect(await activities.reconcileJob(jobId)).toBe('failed');

    expect((await getJob(testDb.db, jobId)).errorMessage).toBe(
      'preview: Transcoding failed',
    );
  }, 60_000);

  it.each<[ProcessJobResult, Partial<Record<string, unknown>>]>([
    [
      { status: 'succeeded', note: null },
      { status: 'succeeded', reviewDecision: 'approve', reviewNote: null },
    ],
    [
      { status: 'rejected', note: 'Audio out of sync' },
      {
        status: 'rejected',
        reviewDecision: 'reject',
        reviewNote: 'Audio out of sync',
      },
    ],
  ])(
    'a completed run returning %j sets the job from its result',
    async (result, expected) => {
      const jobId = await job('awaiting_review', {
        ...Object.fromEntries(
          [
            'promote',
            'probe',
            'thumbnail',
            'preview',
            'hls_360p',
            'hls_playlist',
          ].map((s) => [s, 'succeeded']),
        ),
        hls_720p: 'skipped',
        hls_1080p: 'skipped',
        qc_review: 'running',
      });
      const handle = await start('completesWith', jobId, [result]);
      await handle.result();

      expect(await activities.reconcileJob(jobId)).toBe(result.status);

      const { job: after, steps } = await snapshot(jobId);
      expect(after).toMatchObject(expected);
      expect(after.completedAt).toBeInstanceOf(Date);
      expect(after.reviewedAt).toBeInstanceOf(Date);
      expect(steps.find((s) => s.name === 'qc_review')).toMatchObject(
        result.status === 'succeeded'
          ? { status: 'succeeded', errorMessage: null }
          : { status: 'failed', errorMessage: 'Rejected: Audio out of sync' },
      );
    },
    60_000,
  );

  it.each<[string, JobStatus]>([
    ['running', 'running'],
    ['waiting for review', 'awaiting_review'],
  ])(
    'leaves a job whose run is still %s unchanged',
    async (_label, status) => {
      const jobId = await job(status);
      const handle = await start('runsUntilStopped', jobId);
      const before = await snapshot(jobId);

      expect(await activities.reconcileJob(jobId)).toBe('unchanged');

      expect(await checkedOnly(jobId, before)).toBe(true);
      await handle.terminate();
    },
    60_000,
  );

  it('leaves a job with no run unchanged', async () => {
    const jobId = await job('queued', {});
    const before = await snapshot(jobId);

    expect(await activities.reconcileJob(jobId)).toBe('unchanged');

    expect(await checkedOnly(jobId, before)).toBe(true);
  }, 60_000);

  it('never changes a job that is already final', async () => {
    const jobId = await job('succeeded', {});
    const handle = await start('runsUntilStopped', jobId);
    await handle.terminate();
    const before = await snapshot(jobId);

    expect(await activities.reconcileJob(jobId)).toBe('unchanged');

    expect(await snapshot(jobId)).toEqual(before);
  }, 60_000);

  describe('findUnfinishedJobs', () => {
    async function aged(status: JobStatus, minutesAgo: number) {
      const created = await insertJob(testDb.db, status);
      await testDb.db
        .update(jobs)
        .set({ updatedAt: sql`now() - make_interval(mins => ${minutesAgo})` })
        .where(sql`${jobs.id} = ${created.id}`);
      return created.id;
    }

    it('lists open jobs untouched for 2 minutes, oldest first', async () => {
      const queued = await aged('queued', 10);
      const running = await aged('running', 5);
      const review = await aged('awaiting_review', 3);
      await aged('running', 1);
      for (const status of ['succeeded', 'failed', 'rejected'] as const) {
        await aged(status, 10);
      }

      expect(await activities.findUnfinishedJobs()).toEqual([
        queued,
        running,
        review,
      ]);
    });

    it(`returns at most ${RECONCILE_BATCH_SIZE}`, async () => {
      await testDb.db.insert(jobs).values(
        Array.from({ length: RECONCILE_BATCH_SIZE + 5 }, () => {
          const id = randomUUID();
          return {
            id,
            status: 'running' as const,
            sourceKey: `uploads/${id}/source`,
            sourceFilename: 'clip.mp4',
            sourceSizeBytes: 1,
            sourceContentType: 'video/mp4',
            updatedAt: new Date(Date.now() - 10 * 60_000),
          };
        }),
      );

      expect(await activities.findUnfinishedJobs()).toHaveLength(
        RECONCILE_BATCH_SIZE,
      );
    });

    it('moves a job found still running to the back, so others are reached', async () => {
      const waiting = await aged('awaiting_review', 30);
      const stuck = await aged('running', 5);
      expect(await activities.findUnfinishedJobs()).toEqual([waiting, stuck]);

      const handle = await start('runsUntilStopped', waiting);
      expect(await activities.reconcileJob(waiting)).toBe('unchanged');

      // Checked just now: not due again until STALE_AFTER has passed.
      expect(await activities.findUnfinishedJobs()).toEqual([stuck]);

      await testDb.db
        .update(jobs)
        .set({
          reconciledAt: sql`now() - make_interval(mins => 3)`,
        })
        .where(sql`${jobs.id} = ${waiting}`);
      // Due again, but seen alive after `stuck` was last written.
      expect(await activities.findUnfinishedJobs()).toEqual([stuck, waiting]);
      await handle.terminate();
    }, 60_000);

    it('never fills a batch with jobs it keeps finding alive', async () => {
      const waiting = await Promise.all(
        Array.from({ length: RECONCILE_BATCH_SIZE }, () =>
          aged('awaiting_review', 30),
        ),
      );
      const stuck = await aged('running', 5);
      expect(await activities.findUnfinishedJobs()).not.toContain(stuck);

      await testDb.db
        .update(jobs)
        .set({ reconciledAt: sql`now()` })
        .where(sql`${jobs.id} in ${waiting}`);

      expect(await activities.findUnfinishedJobs()).toEqual([stuck]);
    });
  });
});
