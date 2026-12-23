import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PROCESS_JOB_WORKFLOW,
  type ProcessJobInput,
  ProcessJobInputSchema,
} from '@repo/contracts/jobs';
import { JOB_SEARCH_ATTRIBUTES } from '@repo/contracts/workflow-attributes';
import {
  Client,
  WorkflowExecutionAlreadyStartedError,
} from '@temporalio/client';
import type { EnvConfig } from '../config/env.schema.js';
import { TEMPORAL_CLIENT } from '../temporal/temporal.module.js';

/** How long a start waits for Temporal before it counts as failed. */
export const START_DEADLINE_MS = 5_000;

/** Temporal refuses a run summary over 400 bytes; UTF-8 needs up to 4 each. */
const SUMMARY_MAX_CHARACTERS = 100;

/** The uploaded file, described on the run for whoever opens it in Temporal. */
export interface JobSource {
  filename: string;
  sizeBytes: number;
  contentType: string;
}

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
   *
   * `source` only labels the run (add-workflow-search-attributes D2): the
   * file name is its summary, which isn't searchable, and nothing here says
   * who uploaded it.
   */
  async start(input: ProcessJobInput, source: JobSource): Promise<void> {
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
            typedSearchAttributes: [
              { key: JOB_SEARCH_ATTRIBUTES.jobStatus, value: 'queued' },
            ],
            staticSummary: summaryOf(source.filename),
            staticDetails: [
              `- Job: ${args.jobId}`,
              `- Size: ${source.sizeBytes} bytes`,
              `- Type: ${source.contentType}`,
            ].join('\n'),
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

function summaryOf(filename: string): string {
  // By code point, so a character is never cut in half.
  const characters = [...filename];
  return characters.length <= SUMMARY_MAX_CHARACTERS
    ? filename
    : `${characters.slice(0, SUMMARY_MAX_CHARACTERS - 1).join('')}…`;
}
