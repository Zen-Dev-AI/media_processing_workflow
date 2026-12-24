// The activity surface the workflow sees. Plain TypeScript with no Nest or
// database imports: workflows import this file as a type only (design D6).
import type { JobStatus, ReviewDecision } from '@repo/contracts/jobs';
import type { StepName } from '@repo/contracts/steps';
import type { MediaMetadata } from '@repo/contracts/uploads';

/**
 * How the workflow calls a step activity. Runs started before
 * `workflowRecordsSuccess` existed pass nothing, and their activities record
 * their own success (ride-out-outages-and-fix-rate-limit-ips D4).
 */
export interface StepActivityOptions {
  /** The workflow calls `markStepSucceeded` once the activity completes. */
  workflowRecordsSuccess: true;
}

/** The attempt that did a step, which only the activity knows. */
export interface StepAttempt {
  /** Temporal's attempt number (1-based). */
  attempt: number;
  /** ISO time, by the worker's clock. */
  startedAt: string;
}

/** What a succeeded step leaves behind. Empty when an old worker did it. */
export interface StepSuccess extends Partial<StepAttempt> {
  /** `probe`: stored on the job, so even a job that fails later shows it. */
  metadata?: MediaMetadata;
  /** `captions`: the detected language, stored on the job. */
  captionsLanguage?: string;
}

export interface JobStatusActivitiesApi {
  /**
   * queued -> running, and creates the job's step records as `pending` in
   * the same transaction. Safe to repeat. Returns the job's status after the
   * update (`running`, or the final status that stopped it), or `null` when
   * there is no such job (stop-run-for-ended-job D1).
   */
  markRunning(jobId: string): Promise<JobStatus | null>;
  /**
   * queued | running | awaiting_review -> failed. No-op if the job is
   * already final.
   */
  markFailed(jobId: string, errorMessage: string): Promise<void>;
  /**
   * running -> awaiting_review, with the `qc_review` step running
   * (add-processing-pipeline design D13).
   */
  markAwaitingReview(jobId: string): Promise<void>;
  /**
   * awaiting_review -> succeeded (approve) or rejected (reject), storing the
   * review. `qc_review` becomes succeeded, or failed with `Rejected: <note>`.
   */
  markReviewed(jobId: string, review: ReviewInput): Promise<void>;
  /**
   * A step that succeeded, with what it found. Safe to repeat; no-op if the
   * step or its job is already final.
   */
  markStepSucceeded(
    jobId: string,
    step: StepName,
    success: StepSuccess,
  ): Promise<void>;
  /** A step that failed for good (after its last attempt). */
  markStepFailed(
    jobId: string,
    step: StepName,
    errorMessage: string,
  ): Promise<void>;
  /** Steps that are not needed for this job: pending -> skipped. */
  markStepsSkipped(jobId: string, steps: readonly StepName[]): Promise<void>;
}

/** A review decision as the workflow passes it to `markReviewed`. */
export interface ReviewInput {
  decision: ReviewDecision;
  note: string | null;
  /** The signed-in user who decided. */
  reviewerId: string;
}

export interface MediaActivitiesApi {
  /**
   * Moves the job's upload to its long-term source key. Safe to repeat.
   * Fails with type `SourceMissing` (not retryable) when the file is gone.
   */
  promoteSource(
    jobId: string,
    options?: StepActivityOptions,
  ): Promise<StepAttempt>;
  /**
   * Reads the source file's metadata. Fails with type `UnsupportedMedia` (not
   * retryable) when it is not audio or video.
   */
  probeMedia(
    jobId: string,
    options?: StepActivityOptions,
  ): Promise<ProbedMedia>;
}

/** The metadata, and the attempt if the workflow records the success. */
export type ProbedMedia = MediaMetadata & { stepAttempt?: StepAttempt };

/**
 * The output steps (add-processing-pipeline design D5). Each records its
 * attempts on its step. A missing FFmpeg fails with type `MediaToolsMissing`
 * (not retryable).
 */
export interface OutputActivitiesApi {
  /** JPEG thumbnail; video sources only. */
  createThumbnail(
    jobId: string,
    metadata: MediaMetadata,
    options?: StepActivityOptions,
  ): Promise<StepAttempt>;
  /** Browser-playable MP4 preview (AAC only for audio sources). */
  createPreview(
    jobId: string,
    metadata: MediaMetadata,
    options?: StepActivityOptions,
  ): Promise<StepAttempt>;
  /** One HLS rendition, by name (`360p`, `720p`, `1080p`). */
  createHlsRendition(
    jobId: string,
    renditionName: string,
    metadata: MediaMetadata,
    options?: StepActivityOptions,
  ): Promise<StepAttempt>;
  /** The master playlist listing the renditions that were made. */
  writeHlsPlaylist(
    jobId: string,
    renditionNames: readonly string[],
    metadata: MediaMetadata,
    options?: StepActivityOptions,
  ): Promise<StepAttempt>;
}

/** What an analysis step's start activity did. */
export type StartedAnalysis =
  /** The stage has the step turned off; nothing was started. */
  | { disabled: true }
  | ({ disabled: false; providerJobId: string } & Partial<StepAttempt>);

/** The state of a managed service's job. */
export interface AnalysisCheck {
  status: 'running' | 'completed' | 'failed';
  failureReason?: string;
}

/** The `captions` step (add-captions D2 to D4). */
export interface CaptionsActivitiesApi {
  /** Starts transcribing the preview and returns at once. */
  startCaptions(jobId: string): Promise<StartedAnalysis>;
  /** Asks the service, for when its event is late or lost. */
  checkCaptions(providerJobId: string): Promise<AnalysisCheck>;
  /**
   * Stores the captions. Returns their language when the workflow records the
   * success; otherwise stores it, and removes the service job.
   */
  finishCaptions(
    jobId: string,
    providerJobId: string,
    options?: StepActivityOptions,
  ): Promise<{ language: string } | undefined>;
  /** Removes the service job. Never fails: the service expires old jobs. */
  removeCaptionsJob(providerJobId: string): Promise<void>;
}

export type JobActivities = JobStatusActivitiesApi &
  MediaActivitiesApi &
  OutputActivitiesApi &
  CaptionsActivitiesApi;

/** What reconcileJob did to a job. */
export type ReconcileOutcome =
  | 'unchanged'
  | 'succeeded'
  | 'rejected'
  | 'failed';

/** The reconciler's activities (add-processing-pipeline design D10). */
export interface ReconcileActivitiesApi {
  /** Ids of open jobs not updated for 2 minutes, oldest first, at most 100. */
  findUnfinishedJobs(): Promise<string[]>;
  /** Writes the outcome of the job's run if it has ended. */
  reconcileJob(jobId: string): Promise<ReconcileOutcome>;
}
