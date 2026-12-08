import type { ConfigService } from '@nestjs/config';
import {
  type Client,
  WorkflowExecutionAlreadyStartedError,
} from '@temporalio/client';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import {
  JobWorkflowStarter,
  START_DEADLINE_MS,
} from './job-workflow.starter.js';

describe('JobWorkflowStarter', () => {
  const jobId = '33333333-3333-4333-8333-333333333333';
  const start = vi.fn();
  const withDeadline = vi.fn(
    async (_deadline: number, fn: () => Promise<unknown>) => fn(),
  );

  function createStarter(): JobWorkflowStarter {
    const client = {
      workflow: { start },
      connection: { withDeadline },
    } as unknown as Client;
    const config = {
      get: vi.fn(() => 'jobs-test-queue'),
    } as unknown as ConfigService<EnvConfig, true>;
    return new JobWorkflowStarter(client, config);
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('starts processJob with workflow ID = job id and single-run policies', async () => {
    await createStarter().start({ jobId });

    expect(start).toHaveBeenCalledWith('processJob', {
      args: [{ jobId }],
      taskQueue: 'jobs-test-queue',
      workflowId: jobId,
      workflowIdConflictPolicy: 'FAIL',
      workflowIdReusePolicy: 'REJECT_DUPLICATE',
    });
  });

  it('bounds the start call with a deadline', async () => {
    const before = Date.now();
    await createStarter().start({ jobId });

    const deadline = withDeadline.mock.calls[0]?.[0] ?? 0;
    expect(deadline).toBeGreaterThanOrEqual(before + START_DEADLINE_MS);
    expect(deadline).toBeLessThanOrEqual(Date.now() + START_DEADLINE_MS);
  });

  it('rejects invalid input without calling Temporal', async () => {
    await expect(
      createStarter().start({ jobId: 'not-a-uuid' }),
    ).rejects.toThrow('Invalid UUID');
    expect(start).not.toHaveBeenCalled();
  });

  it('propagates start errors to the caller', async () => {
    start.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

    await expect(createStarter().start({ jobId })).rejects.toThrow(
      'ECONNREFUSED',
    );
  });

  it('treats a run that already exists for the job as success', async () => {
    start.mockRejectedValueOnce(
      new WorkflowExecutionAlreadyStartedError(
        'Workflow execution already started',
        jobId,
        'processJob',
      ),
    );

    await expect(createStarter().start({ jobId })).resolves.toBeUndefined();
  });
});
