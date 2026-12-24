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
  CAPTIONS_MAX_DURATION_SECONDS,
  HLS_RENDITIONS,
  STEP_LABELS,
  STEP_NAMES,
  type StepName,
} from '@repo/contracts/steps';
import type { MediaMetadata } from '@repo/contracts/uploads';
import { JOB_SEARCH_ATTRIBUTES } from '@repo/contracts/workflow-attributes';
import type { SearchAttributeUpdatePair } from '@temporalio/common';
import {
  ActivityFailure,
  ApplicationFailure,
  condition,
  defineUpdate,
  patched,
  proxyActivities,
  setCurrentDetails,
  setHandler,
  TimeoutFailure,
  upsertSearchAttributes,
  workflowInfo,
} from '@temporalio/workflow';
import type {
  CaptionsActivitiesApi,
  JobStatusActivitiesApi,
  MediaActivitiesApi,
  OutputActivitiesApi,
  StepActivityOptions,
  StepAttempt,
  StepSuccess,
} from '../activities/activities.js';
import { analysisJobs, type AwaitAnalysisJob } from './analysis.js';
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

// Calls to the analysis services (add-captions D2): each only starts, reads or
// stores a service job, so they are short; the workflow does the waiting.
const { startCaptions, checkCaptions, finishCaptions, removeCaptionsJob } =
  proxyActivities<CaptionsActivitiesApi>({
    startToCloseTimeout: '1 minute',
    retry: {
      maximumAttempts: 3,
      initialInterval: '2 seconds',
      backoffCoefficient: 2,
    },
  });

// Status writes: cheap and safe to repeat, so they retry until they succeed;
// a database outage only delays the status instead of leaving the job
// unfinished (design D10).
const {
  markRunning,
  markFailed,
  markAwaitingReview,
  markReviewed,
  markStepSucceeded,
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

/** What the run shows about its job in Temporal. */
interface RunInfo {
  /** Updates search attributes, always after Postgres has the change. */
  index(...pairs: SearchAttributeUpdatePair[]): void;
  /** Says what the run is doing, in its current details. */
  describe(details: string): void;
}

/**
 * Keeps the run findable and readable in Temporal
 * (add-workflow-search-attributes D2, D4). Upserts are commands in the
 * history, so a run started before them must never make one, or its replay
 * fails: such a run can wait for review for days. Remove the patch with
 * `deprecatePatch` once none is left open.
 */
function runInfo(): RunInfo {
  if (!patched('search-attributes')) {
    return { index: () => {}, describe: () => {} };
  }
  return {
    index: (...pairs) => upsertSearchAttributes(pairs),
    describe: setCurrentDetails,
  };
}

/** Records a step's success, with what the activity returned. */
type RecordSuccess = (step: StepName, success: StepSuccess) => Promise<void>;

/**
 * The workflow records each step's success itself, with the status writes'
 * unlimited retries. Once a step activity has completed, Temporal holds that
 * fact, so no database outage can make its work run again
 * (ride-out-outages-and-fix-rate-limit-ips D1).
 *
 * Undefined for a run started before this: its history has no such commands,
 * and its activities record their own success. Remove the patch as in
 * runInfo().
 */
function successWrites(jobId: string): RecordSuccess | undefined {
  if (!patched('step-success-writes')) return undefined;
  return (step, success) =>
    markStepSucceeded.executeWithOptions(
      { summary: `Record succeeded: ${STEP_LABELS[step]}` },
      [jobId, step, success],
    );
}

/** Tells a step activity who records its success. */
function stepOptions(
  recordSuccess: RecordSuccess | undefined,
): StepActivityOptions | undefined {
  return recordSuccess && { workflowRecordsSuccess: true };
}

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
  const info = runInfo();
  const recordSuccess = successWrites(jobId);
  // Before the first await, so no event is missed.
  const awaitAnalysisJob = analysisJobs();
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
      const status = review.decision === 'approve' ? 'succeeded' : 'rejected';
      await markReviewed.executeWithOptions({ summary: `Record ${status}` }, [
        jobId,
        review,
      ]);
      info.index(
        { key: JOB_SEARCH_ATTRIBUTES.jobStatus, value: status },
        { key: JOB_SEARCH_ATTRIBUTES.reviewDecision, value: review.decision },
      );
      info.describe(
        review.decision === 'approve' ? 'Approved' : 'Rejected in review',
      );
      result = { status, note: review.note };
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
    const status = await markRunning.executeWithOptions(
      { summary: 'Record running' },
      [jobId],
    );
    // `undefined` is a result recorded before markRunning returned a status:
    // such a run carries on as it did then, so it replays (design D3).
    if (status !== undefined && status !== 'running') {
      throw ApplicationFailure.create({
        type: JOB_NOT_RUNNABLE,
        message: `Job is ${status ?? 'missing'}; processing skipped`,
        nonRetryable: true,
      });
    }
    info.index({ key: JOB_SEARCH_ATTRIBUTES.jobStatus, value: 'running' });
    info.describe('Processing');
    const metadata = await runSourceSteps(jobId, info, recordSuccess);
    info.index(
      { key: JOB_SEARCH_ATTRIBUTES.hasVideo, value: metadata.video !== null },
      {
        key: JOB_SEARCH_ATTRIBUTES.sourceHeight,
        // null leaves it unset: an audio file has no height.
        value: metadata.video?.height ?? null,
      },
      {
        key: JOB_SEARCH_ATTRIBUTES.sourceDurationSeconds,
        value: metadata.container.durationSeconds,
      },
    );
    await runOutputSteps(
      jobId,
      metadata,
      info,
      awaitAnalysisJob,
      recordSuccess,
    );
    // Open the gate first: the API may see `awaiting_review` in Postgres as
    // soon as the activity writes it, before this code runs again.
    awaitingReview = true;
    await markAwaitingReview.executeWithOptions(
      { summary: 'Record awaiting review' },
      [jobId],
    );
    info.index({
      key: JOB_SEARCH_ATTRIBUTES.jobStatus,
      value: 'awaiting_review',
    });
    info.describe(`Waiting for review since ${workflowTime()} UTC`);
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
    await markFailed.executeWithOptions({ summary: 'Record failed' }, [
      jobId,
      failureMessage(err),
    ]);
    info.index({ key: JOB_SEARCH_ATTRIBUTES.jobStatus, value: 'failed' });
    info.describe('Failed outside a step');
    throw err;
  }
}

/** promote, then probe. If either fails, every later step is skipped. */
async function runSourceSteps(
  jobId: string,
  info: RunInfo,
  recordSuccess: RecordSuccess | undefined,
): Promise<MediaMetadata> {
  const options = stepOptions(recordSuccess);
  let step: StepName = 'promote';
  try {
    const promoted = await promoteSource.executeWithOptions(
      { summary: STEP_LABELS.promote },
      [jobId, options],
    );
    if (recordSuccess) await recordSuccess(step, { ...promoted });
    step = 'probe';
    const { stepAttempt, ...metadata } = await probeMedia.executeWithOptions(
      { summary: STEP_LABELS.probe },
      [jobId, options],
    );
    if (recordSuccess) await recordSuccess(step, { ...stepAttempt, metadata });
    return metadata;
  } catch (err) {
    const message = failureMessage(err);
    await recordStepFailed(jobId, step, message);
    await recordSkipped(jobId, STEP_NAMES.slice(STEP_NAMES.indexOf(step) + 1));
    return failJob(jobId, step, message, info);
  }
}

/**
 * The output steps side by side. Each step's failure is recorded as soon as
 * it happens, and never stops the others (spec "Output step failures"), so
 * the job fails only once every output step has ended. Analysis steps follow
 * the preview and run beside the rest; they never fail the job.
 */
async function runOutputSteps(
  jobId: string,
  metadata: MediaMetadata,
  info: RunInfo,
  awaitAnalysisJob: AwaitAnalysisJob,
  recordSuccess: RecordSuccess | undefined,
): Promise<void> {
  const options = stepOptions(recordSuccess);
  // A run begun before captions existed has no such step, and its replay must
  // not meet new commands. See runInfo() on when to remove this.
  const hasCaptionsStep = patched('captions');
  const { createPreview, createHlsRendition } = transcodeActivities();
  const plan = planOutputs(metadata);
  await recordSkipped(jobId, plan.skipped);
  const failures = new Map<StepName, string>();

  async function run(step: StepName, work: () => Promise<StepAttempt>) {
    if (!plan.run.includes(step)) return false;
    try {
      const attempt = await work();
      if (recordSuccess) await recordSuccess(step, { ...attempt });
      return true;
    } catch (err) {
      const message = failureMessage(err);
      failures.set(step, message);
      await recordStepFailed(jobId, step, message);
      return false;
    }
  }

  async function hls(): Promise<void> {
    const renditions = HLS_RENDITIONS.filter((r) => plan.run.includes(r.step));
    if (renditions.length === 0) return;
    const made = await Promise.allSettled(
      renditions.map((r) =>
        run(r.step, () =>
          createHlsRendition.executeWithOptions(
            { summary: STEP_LABELS[r.step] },
            [jobId, r.name, metadata, options],
          ),
        ),
      ),
    );
    const names = renditions
      .filter((_r, i) => made[i]?.status === 'fulfilled' && made[i].value)
      .map((r) => r.name);
    if (names.length === 0) {
      await recordSkipped(jobId, ['hls_playlist']);
      return;
    }
    await run('hls_playlist', () =>
      writeHlsPlaylist.executeWithOptions(
        { summary: STEP_LABELS.hls_playlist },
        [jobId, names, metadata, options],
      ),
    );
  }

  async function previewThenCaptions(): Promise<void> {
    const made = await run('preview', () =>
      createPreview.executeWithOptions({ summary: STEP_LABELS.preview }, [
        jobId,
        metadata,
        options,
      ]),
    );
    if (hasCaptionsStep) {
      await runCaptions(jobId, made, metadata, awaitAnalysisJob, recordSuccess);
    }
  }

  await Promise.allSettled([
    run('thumbnail', () =>
      createThumbnail.executeWithOptions({ summary: STEP_LABELS.thumbnail }, [
        jobId,
        metadata,
        options,
      ]),
    ),
    previewThenCaptions(),
    hls(),
  ]);

  const failed = STEP_NAMES.find((step) => failures.has(step));
  if (failed) {
    await recordSkipped(jobId, ['qc_review']);
    await failJob(jobId, failed, failures.get(failed)!, info);
  }
}

/**
 * Has the preview transcribed and stores the captions (add-captions D1, D5).
 * A failure is recorded on the step and goes no further: the reviewer can
 * judge a stream without captions.
 */
async function runCaptions(
  jobId: string,
  hasPreview: boolean,
  metadata: MediaMetadata,
  awaitAnalysisJob: AwaitAnalysisJob,
  recordSuccess: RecordSuccess | undefined,
): Promise<void> {
  const duration = metadata.container.durationSeconds ?? 0;
  if (
    !hasPreview ||
    metadata.audio === null ||
    duration > CAPTIONS_MAX_DURATION_SECONDS
  ) {
    await recordSkipped(jobId, ['captions']);
    return;
  }
  try {
    const label = STEP_LABELS.captions;
    const started = await startCaptions.executeWithOptions(
      { summary: `${label}: start` },
      [jobId],
    );
    if (started.disabled) {
      await recordSkipped(jobId, ['captions']);
      return;
    }
    const { providerJobId, attempt, startedAt } = started;
    await awaitAnalysisJob(providerJobId, () =>
      checkCaptions.executeWithOptions({ summary: `${label}: check` }, [
        providerJobId,
      ]),
    );
    const finished = await finishCaptions.executeWithOptions(
      { summary: `${label}: store` },
      [jobId, providerJobId, stepOptions(recordSuccess)],
    );
    if (recordSuccess) {
      await recordSuccess('captions', {
        attempt,
        startedAt,
        captionsLanguage: finished?.language,
      });
      // Last: until the language is stored, a repeat needs the service job.
      await removeCaptionsJob.executeWithOptions(
        { summary: `${label}: clean up` },
        [providerJobId],
      );
    }
  } catch (err) {
    await recordStepFailed(jobId, 'captions', failureMessage(err));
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
  info: RunInfo,
): Promise<never> {
  const jobMessage = `${step}: ${message}`;
  await markFailed.executeWithOptions(
    { summary: `Record failed: ${STEP_LABELS[step]}` },
    [jobId, jobMessage],
  );
  info.index(
    { key: JOB_SEARCH_ATTRIBUTES.jobStatus, value: 'failed' },
    { key: JOB_SEARCH_ATTRIBUTES.failedStep, value: step },
  );
  info.describe(`Failed at ${STEP_LABELS[step]}`);
  throw ApplicationFailure.create({
    type: STEP_FAILED,
    message: jobMessage,
    nonRetryable: true,
  });
}

function recordStepFailed(
  jobId: string,
  step: StepName,
  message: string,
): Promise<void> {
  return markStepFailed.executeWithOptions(
    { summary: `Record step failed: ${STEP_LABELS[step]}` },
    [jobId, step, message],
  );
}

function recordSkipped(
  jobId: string,
  steps: readonly StepName[],
): Promise<void> {
  const labels = steps.map((step) => STEP_LABELS[step]).join(', ');
  return markStepsSkipped.executeWithOptions(
    { summary: `Record skipped: ${labels || 'none'}` },
    [jobId, steps],
  );
}

/** Such as `2026-12-23 19:26`. */
function workflowTime(): string {
  // Deterministic: the SDK replaces Date in the workflow sandbox with the
  // workflow task's time from the history.
  return new Date().toISOString().slice(0, 16).replace('T', ' ');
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
