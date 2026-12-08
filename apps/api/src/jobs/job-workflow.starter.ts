import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PROCESS_JOB_WORKFLOW,
  type ProcessJobInput,
  ProcessJobInputSchema,
} from '@repo/contracts/jobs';
import {
  Client,
  WorkflowExecutionAlreadyStartedError,
} from '@temporalio/client';
import type { EnvConfig } from '../config/env.schema.js';
import { TEMPORAL_CLIENT } from '../temporal/temporal.module.js';

/** How long a start waits for Temporal before it counts as failed. */
export const START_DEADLINE_MS = 5_000;

/**
 * Starts the `processJob` workflow for a job (walking-skeleton design D5). A
 * seam between the ingestion consumer and Temporal so it can be unit tested
 * with a fake; not a provider abstraction.
 */
@Injectable()
export class JobWorkflowStarter {
  constructor(
    @Inject(TEMPORAL_CLIENT) private readonly client: Client,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  /**
   * Starts the job's workflow. A run that already exists for the job counts
   * as success: upload events can be delivered more than once
   * (add-media-upload-ingestion design D7).
   */
  async start(input: ProcessJobInput): Promise<void> {
    // Validate here: workflow code stays free of Zod (design D5).
    const args = ProcessJobInputSchema.parse(input);

    // Without a deadline the client's gRPC retry (10 attempts, backoff up to
    // 5s) blocks the event consumer ~20s per attempt when Temporal is down.
    try {
      await this.client.connection.withDeadline(
        Date.now() + START_DEADLINE_MS,
        () =>
          this.client.workflow.start(PROCESS_JOB_WORKFLOW, {
            args: [args],
            taskQueue: this.config.get('TEMPORAL_TASK_QUEUE', { infer: true }),
            // Workflow ID = job id, and never a second run for the same job:
            // fail if a run is in progress, reject reuse of a closed run's ID.
            workflowId: args.jobId,
            workflowIdConflictPolicy: 'FAIL',
            workflowIdReusePolicy: 'REJECT_DUPLICATE',
          }),
      );
    } catch (err) {
      if (err instanceof WorkflowExecutionAlreadyStartedError) {
        return;
      }
      throw err;
    }
  }
}
