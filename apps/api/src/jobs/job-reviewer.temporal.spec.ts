import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { SubmitReviewInput } from '@repo/contracts/processing';
import { Client } from '@temporalio/client';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import {
  bundleWorkflowCode,
  DefaultLogger,
  Runtime,
  Worker,
  type WorkflowBundleWithSourceMap,
} from '@temporalio/worker';
import { JobReviewer } from './job-reviewer.js';
import { DATABASE_IS_UP } from './reviewable-job.workflow.factory.js';

const TASK_QUEUE = 'job-reviewer-test';
/** Stands in for both deadlines, so the tests don't wait 10 s. */
const TEST_DEADLINE_MS = 1_500;

const APPROVE: SubmitReviewInput = {
  decision: 'approve',
  note: null,
  reviewerId: '44444444-4444-4444-8444-444444444444',
};
const REJECT: SubmitReviewInput = {
  ...APPROVE,
  decision: 'reject',
  note: 'Audio out of sync',
};

// The real JobReviewer and a real run on Temporal's test server, because what
// matters here is Temporal's own behavior: what a timeout hides, and what a
// repeated Update ID does (confirm-accepted-reviews).
describe('JobReviewer on a Temporal server', () => {
  let env: TestWorkflowEnvironment;
  let client: Client;
  let workflowBundle: WorkflowBundleWithSourceMap;
  let reviewer: JobReviewer;

  beforeAll(async () => {
    const logger = new DefaultLogger('ERROR');
    Runtime.install({ logger });
    env = await TestWorkflowEnvironment.createTimeSkipping();
    client = new Client({ connection: env.connection });
    workflowBundle = await bundleWorkflowCode({
      workflowsPath: fileURLToPath(
        new URL('./reviewable-job.workflow.factory.ts', import.meta.url),
      ),
      logger,
    });
    reviewer = new JobReviewer({
      workflow: client.workflow,
      connection: {
        withDeadline: <T>(_deadline: number, fn: () => Promise<T>) =>
          env.connection.withDeadline(Date.now() + TEST_DEADLINE_MS, fn),
      },
    } as unknown as Client);
  }, 180_000);

  afterAll(() => env?.teardown());

  /** Each run has its own task queue, so a test decides if it has a worker. */
  async function startRun({ databaseIsUp }: { databaseIsUp: boolean }) {
    const jobId = randomUUID();
    const taskQueue = `${TASK_QUEUE}-${jobId}`;
    const handle = await client.workflow.start('reviewableJob', {
      args: [{ databaseIsUp }],
      workflowId: jobId,
      taskQueue,
    });
    const withWorker = async <T>(fn: () => Promise<T>): Promise<T> => {
      const worker = await Worker.create({
        connection: env.nativeConnection,
        taskQueue,
        workflowBundle,
      });
      return worker.runUntil(fn);
    };
    return { jobId, handle, withWorker };
  }

  const refusal = (reason: string) =>
    expect.objectContaining({ name: 'ReviewRefusedError', reason });

  it('a decision that cannot be saved yet is accepted, and sending it again joins it', async () => {
    const { jobId, handle, withWorker } = await startRun({
      databaseIsUp: false,
    });

    await withWorker(async () => {
      expect(await reviewer.submit(jobId, APPROVE)).toBe('accepted');
      expect(await reviewer.submit(jobId, APPROVE)).toBe('accepted');

      await handle.signal(DATABASE_IS_UP);

      expect(await handle.result()).toEqual({
        status: 'succeeded',
        note: null,
      });
    });
    const { events } = await handle.fetchHistory();
    expect(
      events?.filter((e) => e.workflowExecutionUpdateAcceptedEventAttributes),
    ).toHaveLength(1);
  }, 30_000);

  it('a different decision after an accepted one is refused, and the first stands', async () => {
    const { jobId, handle, withWorker } = await startRun({
      databaseIsUp: false,
    });

    await withWorker(async () => {
      expect(await reviewer.submit(jobId, APPROVE)).toBe('accepted');
      await expect(reviewer.submit(jobId, REJECT)).rejects.toEqual(
        refusal('not-awaiting-review'),
      );

      await handle.signal(DATABASE_IS_UP);

      expect(await handle.result()).toMatchObject({ status: 'succeeded' });
    });
  }, 30_000);

  it('after the run ended, the same decision is recorded and another is refused', async () => {
    const { jobId, handle, withWorker } = await startRun({
      databaseIsUp: true,
    });

    await withWorker(async () => {
      expect(await reviewer.submit(jobId, APPROVE)).toBe('recorded');
      await handle.result();

      expect(await reviewer.submit(jobId, APPROVE)).toBe('recorded');
      await expect(reviewer.submit(jobId, REJECT)).rejects.toEqual(
        refusal('not-awaiting-review'),
      );
    });
  }, 30_000);

  it('a refused decision is refused, and leaves the review open', async () => {
    const { jobId, withWorker } = await startRun({ databaseIsUp: true });

    await withWorker(async () => {
      await expect(
        reviewer.submit(jobId, { ...REJECT, note: null }),
      ).rejects.toEqual(refusal('note-required'));

      expect(await reviewer.submit(jobId, REJECT)).toBe('recorded');
    });
  }, 30_000);

  it('with the worker down it fails, and the same decision goes through later', async () => {
    const { jobId, handle, withWorker } = await startRun({
      databaseIsUp: true,
    });

    await expect(reviewer.submit(jobId, APPROVE)).rejects.toMatchObject({
      name: 'WorkflowUpdateRPCTimeoutOrCancelledError',
    });

    await withWorker(async () => {
      expect(await reviewer.submit(jobId, APPROVE)).toBe('recorded');
      expect(await handle.result()).toMatchObject({ status: 'succeeded' });
    });
  }, 30_000);
});
