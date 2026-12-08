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
  MediaActivitiesApi,
} from '../activities/activities.js';

// Media steps (D8): up to 5 attempts with backoff for I/O errors. Failures
// that retrying cannot fix (SourceMissing, UnsupportedMedia) are thrown as
// non-retryable by the activities, so they fail on the first attempt.
const { promoteSource, probeMedia } = proxyActivities<MediaActivitiesApi>({
  startToCloseTimeout: '2 minutes',
  retry: {
    maximumAttempts: 5,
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
 * One run per job; the workflow ID is the job id (D5). Promotes the upload
 * to its long-term key, reads its metadata with ffprobe, and stores it.
 * Records progress in Postgres through activities (D3) and, on failure,
 * records the error and rethrows so Temporal also shows the run as failed.
 */
export async function processJob(input: ProcessJobInput): Promise<void> {
  try {
    await markRunning(input.jobId);
    await promoteSource(input.jobId);
    const metadata = await probeMedia(input.jobId);
    await markSucceeded(input.jobId, metadata);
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
