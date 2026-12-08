import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { JobScenario } from '@repo/contracts';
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
      simulateProcessing: vi.fn(async () => {}),
      ...overrides,
    } as never;
  }

  async function runProcessJob(
    activities: JobActivities,
    scenario: JobScenario,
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
        args: [{ jobId, scenario }],
        workflowId: jobId,
        taskQueue: TASK_QUEUE,
      }),
    );
    return { jobId, result };
  }

  it('marks the job running, processes it, then marks it succeeded', async () => {
    const activities = mockActivities();

    const { jobId, result } = await runProcessJob(
      activities as unknown as JobActivities,
      'succeed',
    );
    await result;

    expect(activities.markRunning).toHaveBeenCalledWith(jobId);
    expect(activities.simulateProcessing).toHaveBeenCalledWith('succeed');
    expect(activities.markSucceeded).toHaveBeenCalledWith(jobId);
    expect(activities.markFailed).not.toHaveBeenCalled();

    const order = [
      activities.markRunning,
      activities.simulateProcessing,
      activities.markSucceeded,
    ].map((fn) => fn.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => (a ?? 0) - (b ?? 0)));
  }, 60_000);

  it('retries processing 3 times, records the failure, then fails the run', async () => {
    const activities = mockActivities({
      simulateProcessing: vi.fn(async () => {
        throw ApplicationFailure.retryable(
          'Simulated processing failure',
          'SimulatedProcessingFailure',
        );
      }),
    });

    const { jobId, result } = await runProcessJob(
      activities as unknown as JobActivities,
      'fail',
    );
    const err = await result.then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(WorkflowFailedError);
    expect(activities.simulateProcessing).toHaveBeenCalledTimes(3);
    expect(activities.markFailed).toHaveBeenCalledWith(
      jobId,
      'Simulated processing failure',
    );
    expect(activities.markSucceeded).not.toHaveBeenCalled();
  }, 60_000);

  it('records a failure that happens before processing starts', async () => {
    const activities = mockActivities({
      markRunning: vi.fn(async () => {
        throw ApplicationFailure.nonRetryable('Job not found', 'JobNotFound');
      }),
    });

    const { jobId, result } = await runProcessJob(
      activities as unknown as JobActivities,
      'succeed',
    );
    const err = await result.then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(WorkflowFailedError);
    expect(activities.simulateProcessing).not.toHaveBeenCalled();
    expect(activities.markFailed).toHaveBeenCalledWith(jobId, 'Job not found');
  }, 60_000);
});
