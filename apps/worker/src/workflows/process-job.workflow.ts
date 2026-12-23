// Runs in Temporal's deterministic workflow sandbox: import only
// @temporalio/workflow, the Zod-free contract modules and type-only imports.
// No I/O, Nest, database, Zod, Date.now() or Math.random() here; side effects
// belong in activities.
import type { ProcessJobInput } from '@repo/contracts/jobs';
import {
  type ProcessJobResult,
  SUBMIT_REVIEW_UPDATE,
  type SubmitReviewInput,
  transcodeTaskQueue,
} from '@repo/contracts/processing';
import {
  HLS_RENDITIONS,
  STEP_NAMES,
  type StepName,
} from '@repo/contracts/steps';
import type { MediaMetadata } from '@repo/contracts/uploads';
import {
  ActivityFailure,
  ApplicationFailure,
  condition,
  defineUpdate,
  proxyActivities,
  setHandler,
  TimeoutFailure,
  workflowInfo,
} from '@temporalio/workflow';
import type {
  JobStatusActivitiesApi,
  MediaActivitiesApi,
  OutputActivitiesApi,
} from '../activities/activities.js';
import { planOutputs } from './plan.js';
import { reviewRefusal } from './review-gate.js';

/** The QC decision, sent by the API as a Workflow Update (design D13). */
export const submitReview = defineUpdate<ProcessJobResult, [SubmitReviewInput]>(
  SUBMIT_REVIEW_UPDATE,
);

// promote and probe (ingestion D8): up to 5 attempts with backoff for I/O
// errors. Failures retrying cannot fix are thrown as non-retryable.
const { promoteSource, probeMedia } = proxyActivities<MediaActivitiesApi>({
  startToCloseTimeout: '2 minutes',
  retry: {
    maximumAttempts: 5,
    initialInterval: '1 second',
    backoffCoefficient: 2,
  },
});

// Output steps (design D6). Transcodes run on their own task queue, whose
// worker limits how many run at once; they heartbeat, so a dead worker is
// noticed within a minute rather than at the hour's timeout. The queue is
// named after the run's own queue, so it is made inside the workflow.
function transcodeActivities() {
  return proxyActivities<
    Pick<OutputActivitiesApi, 'createPreview' | 'createHlsRendition'>
  >({
    taskQueue: transcodeTaskQueue(workflowInfo().taskQueue),
    startToCloseTimeout: '60 minutes',
    heartbeatTimeout: '60 seconds',
    retry: {
      maximumAttempts: 3,
      initialInterval: '5 seconds',
      backoffCoefficient: 2,
    },
  });
}
const { createThumbnail } = proxyActivities<
  Pick<OutputActivitiesApi, 'createThumbnail'>
>({
  startToCloseTimeout: '2 minutes',
  // Heartbeats every 5 s, so a dead worker doesn't hold the job up for the
  // whole 2 minutes.
  heartbeatTimeout: '30 seconds',
  retry: { maximumAttempts: 3, initialInterval: '1 second' },
});
const { writeHlsPlaylist } = proxyActivities<
  Pick<OutputActivitiesApi, 'writeHlsPlaylist'>
>({
  startToCloseTimeout: '1 minute',
  retry: { maximumAttempts: 5, initialInterval: '1 second' },
});

// Status writes: cheap and safe to repeat, so they retry until they succeed;
// a database outage only delays the status instead of leaving the job
// unfinished (design D10).
const {
  markRunning,
  markFailed,
  markAwaitingReview,
  markReviewed,
  markStepFailed,
  markStepsSkipped,
} = proxyActivities<JobStatusActivitiesApi>({
  startToCloseTimeout: '10 seconds',
  retry: {
    initialInterval: '1 second',
    backoffCoefficient: 2,
    maximumInterval: '30 seconds',
  },
});

/** A failure already recorded on the job; rethrown so the run fails too. */
const STEP_FAILED = 'StepFailed';
/**
 * The job was not `running` after markRunning (it already ended, or is
 * missing), so the run stops without touching it (stop-run-for-ended-job D2).
 */
const JOB_NOT_RUNNABLE = 'JobNotRunnable';

/**
 * One run per job; the workflow ID is the job id (walking-skeleton D5).
 * Promotes and probes the source, makes the outputs side by side, then waits
 * for a person to approve or reject them (design D4, D13). Steps and the job
 * are recorded in Postgres through activities. A failed job also fails the
 * run, with the job's error message; a rejection completes it.
 */
export async function processJob(
  input: ProcessJobInput,
): Promise<ProcessJobResult> {
  const { jobId } = input;
  // Outputs are ready: the gate accepts a decision from here on.
  let awaitingReview = false;
  // The job is `awaiting_review` in Postgres, so markReviewed's guard holds.
  let awaitingReviewRecorded = false;
  let decision: SubmitReviewInput | undefined;
  let result: ProcessJobResult | undefined;

  setHandler(
    submitReview,
    async (review) => {
      // Set before the first await, so a second Update is refused.
      decision = review;
      // A decision can arrive between the outputs being ready and the job's
      // status being written; record it only after that write.
      await condition(() => awaitingReviewRecorded);
      await markReviewed(jobId, review);
      result = {
        status: review.decision === 'approve' ? 'succeeded' : 'rejected',
        note: review.note,
      };
      return result;
    },
    {
      validator: (review) => {
        const refusal = reviewRefusal(
          { awaitingReview, decided: decision !== undefined },
          review,
        );
        if (refusal) throw refusal;
      },
    },
  );

  try {
    const status = await markRunning(jobId);
    // `undefined` is a result recorded before markRunning returned a status:
    // such a run carries on as it did then, so it replays (design D3).
    if (status !== undefined && status !== 'running') {
      throw ApplicationFailure.create({
        type: JOB_NOT_RUNNABLE,
        message: `Job is ${status ?? 'missing'}; processing skipped`,
        nonRetryable: true,
      });
    }
    const metadata = await runSourceSteps(jobId);
    await runOutputSteps(jobId, metadata);
    // Open the gate first: the API may see `awaiting_review` in Postgres as
    // soon as the activity writes it, before this code runs again.
    awaitingReview = true;
    await markAwaitingReview(jobId);
    awaitingReviewRecorded = true;
    // No deadline: the run sleeps in Temporal until someone decides.
    await condition(() => result !== undefined);
    return result!;
  } catch (err) {
    if (
      err instanceof ApplicationFailure &&
      (err.type === STEP_FAILED || err.type === JOB_NOT_RUNNABLE)
    ) {
      throw err;
    }
    // Anything else (a bug, or a failure outside a step) still ends the job.
    await markFailed(jobId, failureMessage(err));
    throw err;
  }
}

/** promote, then probe. If either fails, every later step is skipped. */
async function runSourceSteps(jobId: string): Promise<MediaMetadata> {
  let step: StepName = 'promote';
  try {
    await promoteSource(jobId);
    step = 'probe';
    return await probeMedia(jobId);
  } catch (err) {
    const message = failureMessage(err);
    await markStepFailed(jobId, step, message);
    await markStepsSkipped(
      jobId,
      STEP_NAMES.slice(STEP_NAMES.indexOf(step) + 1),
    );
    return failJob(jobId, step, message);
  }
}

/**
 * The output steps side by side. Each step's failure is recorded as soon as
 * it happens, and never stops the others (spec "Output step failures"), so
 * the job fails only once every output step has ended.
 */
async function runOutputSteps(
  jobId: string,
  metadata: MediaMetadata,
): Promise<void> {
  const { createPreview, createHlsRendition } = transcodeActivities();
  const plan = planOutputs(metadata);
  await markStepsSkipped(jobId, plan.skipped);
  const failures = new Map<StepName, string>();

  async function run(step: StepName, work: () => Promise<void>) {
    if (!plan.run.includes(step)) return false;
    try {
      await work();
      return true;
    } catch (err) {
      const message = failureMessage(err);
      failures.set(step, message);
      await markStepFailed(jobId, step, message);
      return false;
    }
  }

  async function hls(): Promise<void> {
    const renditions = HLS_RENDITIONS.filter((r) => plan.run.includes(r.step));
    if (renditions.length === 0) return;
    const made = await Promise.allSettled(
      renditions.map((r) =>
        run(r.step, () => createHlsRendition(jobId, r.name, metadata)),
      ),
    );
    const names = renditions
      .filter((_r, i) => made[i]?.status === 'fulfilled' && made[i].value)
      .map((r) => r.name);
    if (names.length === 0) {
      await markStepsSkipped(jobId, ['hls_playlist']);
      return;
    }
    await run('hls_playlist', () => writeHlsPlaylist(jobId, names, metadata));
  }

  await Promise.allSettled([
    run('thumbnail', () => createThumbnail(jobId, metadata)),
    run('preview', () => createPreview(jobId, metadata)),
    hls(),
  ]);

  const failed = STEP_NAMES.find((step) => failures.has(step));
  if (failed) {
    await markStepsSkipped(jobId, ['qc_review']);
    await failJob(jobId, failed, failures.get(failed)!);
  }
}

/**
 * Records the job as failed with `<step>: <message>` (spec "Failed
 * processing") and fails the run with the same message, which the
 * reconciler reads (design D10).
 */
async function failJob(
  jobId: string,
  step: StepName,
  message: string,
): Promise<never> {
  const jobMessage = `${step}: ${message}`;
  await markFailed(jobId, jobMessage);
  throw ApplicationFailure.create({
    type: STEP_FAILED,
    message: jobMessage,
    nonRetryable: true,
  });
}

/** The underlying cause's message; `markFailed` makes it safe to store. */
function failureMessage(err: unknown): string {
  if (err instanceof ActivityFailure && err.cause) {
    if (err.cause instanceof TimeoutFailure) {
      return 'Timed out';
    }
    return err.cause.message;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return 'Processing failed';
}
