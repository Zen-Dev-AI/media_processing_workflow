import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { MediaMetadata } from '@repo/contracts/uploads';
import { WorkflowFailedError } from '@temporalio/client';
import { ApplicationFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import {
  bundleWorkflowCode,
  DefaultLogger,
  Runtime,
  Worker,
  type WorkflowBundleWithSourceMap,
} from '@temporalio/worker';
import { vi } from 'vitest';
import type { JobActivities } from '../activities/activities.js';
import { UNSUPPORTED_MEDIA_MESSAGE } from '../probe/media-probe.js';
import { SOURCE_MISSING_MESSAGE } from '../storage/media-storage.js';

const METADATA: MediaMetadata = {
  container: {
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    durationSeconds: 1,
    bitRate: 84832,
  },
  video: { codec: 'h264', width: 320, height: 240, frameRate: 25 },
  audio: { codec: 'aac', channels: 1, sampleRate: 44100 },
};

// Workflow tests run on Temporal's time-skipping test server (design D13 /
// Open Questions): the SDK downloads it on first run and caches it. Timers,
// including retry backoff, are skipped, so retry paths run instantly.
// Activities are mocks: this tests the workflow's orchestration only.

const TASK_QUEUE = 'process-job-workflow-test';

describe('processJob workflow', () => {
  let env: TestWorkflowEnvironment;
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    Runtime.install({ logger: new DefaultLogger('ERROR') });
    env = await TestWorkflowEnvironment.createTimeSkipping();
    bundle = await bundleWorkflowCode({
      workflowsPath: fileURLToPath(
        new URL('./process-job.workflow.ts', import.meta.url),
      ),
      logger: new DefaultLogger('ERROR'),
    });
  }, 180_000);

  afterAll(async () => {
    await env?.teardown();
  });

  function mockActivities(overrides: Partial<JobActivities> = {}): {
    [K in keyof JobActivities]: ReturnType<typeof vi.fn>;
  } {
    return {
      markRunning: vi.fn(async () => {}),
      markSucceeded: vi.fn(async () => {}),
      markFailed: vi.fn(async () => {}),
      markAwaitingReview: vi.fn(async () => {}),
      markReviewed: vi.fn(async () => {}),
      markStepFailed: vi.fn(async () => {}),
      markStepsSkipped: vi.fn(async () => {}),
      promoteSource: vi.fn(async () => {}),
      probeMedia: vi.fn(async () => METADATA),
      ...overrides,
    } as never;
  }

  async function runProcessJob(
    activities: JobActivities,
  ): Promise<{ jobId: string; result: Promise<void> }> {
    const jobId = randomUUID();
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: TASK_QUEUE,
      workflowBundle: bundle,
      activities,
    });
    const result = worker.runUntil(
      env.client.workflow.execute('processJob', {
        args: [{ jobId }],
        workflowId: jobId,
        taskQueue: TASK_QUEUE,
      }),
    );
    return { jobId, result };
  }

  /** Runs the workflow to its failure and returns the error. */
  async function runToFailure(
    activities: ReturnType<typeof mockActivities>,
  ): Promise<{ jobId: string; err: unknown }> {
    const { jobId, result } = await runProcessJob(
      activities as unknown as JobActivities,
    );
    const err = await result.then(
      () => undefined,
      (e: unknown) => e,
    );
    return { jobId, err };
  }

  it('marks running, promotes, probes, then stores the metadata', async () => {
    const activities = mockActivities();

    const { jobId, result } = await runProcessJob(
      activities as unknown as JobActivities,
    );
    await result;

    expect(activities.markRunning).toHaveBeenCalledWith(jobId);
    expect(activities.promoteSource).toHaveBeenCalledWith(jobId);
    expect(activities.probeMedia).toHaveBeenCalledWith(jobId);
    expect(activities.markSucceeded).toHaveBeenCalledWith(jobId);
    expect(activities.markFailed).not.toHaveBeenCalled();

    const order = [
      activities.markRunning,
      activities.promoteSource,
      activities.probeMedia,
      activities.markSucceeded,
    ].map((fn) => fn.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => (a ?? 0) - (b ?? 0)));
  }, 60_000);

  it('fails unsupported media after one attempt', async () => {
    const activities = mockActivities({
      probeMedia: vi.fn(async () => {
        // What MediaActivities throws for UnsupportedMediaError.
        throw ApplicationFailure.nonRetryable(
          UNSUPPORTED_MEDIA_MESSAGE,
          'UnsupportedMedia',
        );
      }),
    });

    const { jobId, err } = await runToFailure(activities);

    expect(err).toBeInstanceOf(WorkflowFailedError);
    expect(activities.probeMedia).toHaveBeenCalledTimes(1);
    expect(activities.markFailed).toHaveBeenCalledWith(
      jobId,
      UNSUPPORTED_MEDIA_MESSAGE,
    );
    expect(activities.markSucceeded).not.toHaveBeenCalled();
  }, 60_000);

  it('fails a missing source after one attempt, without probing', async () => {
    const activities = mockActivities({
      promoteSource: vi.fn(async () => {
        // What MediaActivities throws for SourceMissingError.
        throw ApplicationFailure.nonRetryable(
          SOURCE_MISSING_MESSAGE,
          'SourceMissing',
        );
      }),
    });

    const { jobId, err } = await runToFailure(activities);

    expect(err).toBeInstanceOf(WorkflowFailedError);
    expect(activities.promoteSource).toHaveBeenCalledTimes(1);
    expect(activities.probeMedia).not.toHaveBeenCalled();
    expect(activities.markFailed).toHaveBeenCalledWith(
      jobId,
      SOURCE_MISSING_MESSAGE,
    );
  }, 60_000);

  it.each(['promoteSource', 'probeMedia'] as const)(
    'retries a failing %s 5 times, then records the failure',
    async (step) => {
      const activities = mockActivities({
        [step]: vi.fn(async () => {
          throw new Error('ffprobe failed: Connection refused');
        }),
      });

      const { jobId, err } = await runToFailure(activities);

      expect(err).toBeInstanceOf(WorkflowFailedError);
      expect(activities[step]).toHaveBeenCalledTimes(5);
      expect(activities.markFailed).toHaveBeenCalledWith(
        jobId,
        'ffprobe failed: Connection refused',
      );
      expect(activities.markSucceeded).not.toHaveBeenCalled();
    },
    60_000,
  );

  it('records a failure that happens before processing starts', async () => {
    const activities = mockActivities({
      markRunning: vi.fn(async () => {
        throw ApplicationFailure.nonRetryable('Job not found', 'JobNotFound');
      }),
    });

    const { jobId, err } = await runToFailure(activities);

    expect(err).toBeInstanceOf(WorkflowFailedError);
    expect(activities.promoteSource).not.toHaveBeenCalled();
    expect(activities.markFailed).toHaveBeenCalledWith(jobId, 'Job not found');
  }, 60_000);
});
