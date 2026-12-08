// Runs in Temporal's deterministic workflow sandbox: import only
// @temporalio/workflow plus type-only imports. No I/O, Nest, database, Zod,
// Date.now() or Math.random() here; side effects belong in activities.
import type { ProcessJobInput } from '@repo/contracts';
import {
  ActivityFailure,
  ApplicationFailure,
  proxyActivities,
} from '@temporalio/workflow';
import type {
  JobStatusActivitiesApi,
  ProcessingActivitiesApi,
} from '../activities/activities.js';

// Processing: a few quick retries, then give up so the job can fail (D8).
const { simulateProcessing } = proxyActivities<ProcessingActivitiesApi>({
  startToCloseTimeout: '30 seconds',
  retry: {
    maximumAttempts: 3,
    initialInterval: '1 second',
    backoffCoefficient: 2,
  },
});

// Status writes: cheap and safe to repeat (D4), so keep retrying for up to
// 5 minutes; a short database outage then only delays the status (D8).
const { markRunning, markSucceeded, markFailed } =
  proxyActivities<JobStatusActivitiesApi>({
    startToCloseTimeout: '10 seconds',
    scheduleToCloseTimeout: '5 minutes',
    retry: {
      initialInterval: '1 second',
      backoffCoefficient: 2,
      maximumInterval: '30 seconds',
    },
  });

/**
 * One run per job; the workflow ID is the job id (D5). Records progress in
 * Postgres through activities (D3) and, on failure, records the error and
 * rethrows so Temporal also shows the run as failed (D9).
 */
export async function processJob(input: ProcessJobInput): Promise<void> {
  try {
    await markRunning(input.jobId);
    await simulateProcessing(input.scenario);
    await markSucceeded(input.jobId);
  } catch (err) {
    await markFailed(input.jobId, failureMessage(err));
    throw err;
  }
}

/** The underlying cause's message; `markFailed` makes it safe to store. */
function failureMessage(err: unknown): string {
  if (err instanceof ActivityFailure && err.cause) {
    return err.cause.message;
  }
  if (err instanceof ApplicationFailure || err instanceof Error) {
    return err.message;
  }
  return 'Processing failed';
}
