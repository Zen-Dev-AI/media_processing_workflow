import { and, eq, jobs, jobSteps, sql } from '@repo/db';
import { createTestDb, type TestDb } from '@repo/db/testing';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { insertJob, insertSteps } from '../jobs/jobs.factory.js';
import { JOB_CHANGED_CHANNEL } from './postgres-job-change-feed.js';

// The notify_job_changed triggers (migration 0005, add-live-job-updates
// D2; payload from 0006, improve-live-update-efficiency D1; reconcile check
// time ignored from 0007, harden-for-growth D1), run against PGlite with the
// real migrations.
describe('job change triggers', () => {
  let testDb: TestDb;
  let notified: string[];
  let unlisten: () => Promise<void>;

  beforeAll(async () => {
    testDb = await createTestDb();
  });

  beforeEach(async () => {
    notified = [];
    unlisten = await testDb.listen(JOB_CHANGED_CHANNEL, (payload) => {
      notified.push(payload);
    });
  });

  afterEach(async () => {
    await unlisten();
    await testDb.reset();
  });

  afterAll(async () => {
    await testDb.close();
  });

  /** Notifications arrive after the statement; wait until they settle. */
  async function settled(): Promise<void> {
    await testDb.db.execute(sql`select 1`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  it('announces a new job as job:<id>', async () => {
    const job = await insertJob(testDb.db);

    await vi.waitFor(() => expect(notified).toEqual([`job:${job.id}`]));
  });

  it('announces an updated job as job:<id>', async () => {
    const job = await insertJob(testDb.db);
    await settled();
    notified = [];

    await testDb.db
      .update(jobs)
      .set({ status: 'running' })
      .where(eq(jobs.id, job.id));

    await vi.waitFor(() => expect(notified).toEqual([`job:${job.id}`]));
  });

  it('announces a step change as steps:<job id>', async () => {
    const job = await insertJob(testDb.db, { status: 'running' });
    await insertSteps(testDb.db, job.id);
    await settled();
    notified = [];

    await testDb.db
      .update(jobSteps)
      .set({ status: 'running' })
      .where(and(eq(jobSteps.jobId, job.id), eq(jobSteps.name, 'probe')));

    await vi.waitFor(() => expect(notified).toEqual([`steps:${job.id}`]));
  });

  it('sends one notification per table for a transaction touching a job and its steps', async () => {
    const job = await insertJob(testDb.db, { status: 'running' });
    await insertSteps(testDb.db, job.id);
    await settled();
    notified = [];

    await testDb.db.transaction(async (tx) => {
      await tx
        .update(jobs)
        .set({ status: 'awaiting_review' })
        .where(eq(jobs.id, job.id));
      await tx
        .update(jobSteps)
        .set({ status: 'skipped' })
        .where(eq(jobSteps.jobId, job.id));
    });

    const expected = [`job:${job.id}`, `steps:${job.id}`];
    await vi.waitFor(() => expect(notified).toEqual(expected));
    await settled();
    expect(notified).toEqual(expected);
  });

  it('sends nothing for a guarded update that matches no row', async () => {
    const job = await insertJob(testDb.db, { status: 'succeeded' });
    await settled();
    notified = [];

    await testDb.db
      .update(jobs)
      .set({ status: 'running' })
      .where(and(eq(jobs.id, job.id), eq(jobs.status, 'queued')));
    await settled();

    expect(notified).toEqual([]);
  });

  it('sends nothing when only the reconcile check time changes', async () => {
    const job = await insertJob(testDb.db, { status: 'awaiting_review' });
    await settled();
    notified = [];

    await testDb.db
      .update(jobs)
      .set({ reconciledAt: sql`now()` })
      .where(eq(jobs.id, job.id));
    await settled();

    expect(notified).toEqual([]);
  });

  it('still announces a change made together with the check time', async () => {
    const job = await insertJob(testDb.db, { status: 'running' });
    await settled();
    notified = [];

    await testDb.db
      .update(jobs)
      .set({ status: 'failed', reconciledAt: sql`now()` })
      .where(eq(jobs.id, job.id));

    await vi.waitFor(() => expect(notified).toEqual([`job:${job.id}`]));
  });
});
