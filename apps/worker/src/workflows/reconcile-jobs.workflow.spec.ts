import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ApplicationFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { vi } from 'vitest';

const TASK_QUEUE = 'reconcile-jobs-workflow-test';

describe('reconcileJobs workflow', () => {
  let env: TestWorkflowEnvironment;

  beforeAll(async () => {
    Runtime.install({ logger: new DefaultLogger('ERROR') });
    env = await TestWorkflowEnvironment.createTimeSkipping();
  }, 180_000);

  afterAll(async () => {
    await env?.teardown();
  });

  it('reconciles each job in turn, and one failing job does not stop the rest', async () => {
    const activities = {
      findUnfinishedJobs: vi.fn(async () => ['a', 'b', 'c', 'd']),
      reconcileJob: vi.fn(async (jobId: string) => {
        if (jobId === 'b') {
          throw ApplicationFailure.nonRetryable('Temporal call failed');
        }
        return jobId === 'c' ? 'unchanged' : 'failed';
      }),
    };
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: TASK_QUEUE,
      workflowsPath: fileURLToPath(
        new URL('./reconcile-jobs.workflow.ts', import.meta.url),
      ),
      activities,
    });

    const result = await worker.runUntil(
      env.client.workflow.execute('reconcileJobs', {
        workflowId: randomUUID(),
        taskQueue: TASK_QUEUE,
      }),
    );

    expect(result).toEqual({ checked: 4, reconciled: 2, errors: 1 });
    expect(activities.reconcileJob.mock.calls.map(([id]) => id)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  }, 60_000);
});
