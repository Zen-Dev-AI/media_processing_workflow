// The activity surface the workflow sees. Plain TypeScript with no Nest or
// database imports: workflows import this file as a type only (design D6).
import type { ReviewDecision } from '@repo/contracts/jobs';
import type { StepName } from '@repo/contracts/steps';
import type { MediaMetadata } from '@repo/contracts/uploads';

export interface JobStatusActivitiesApi {
  /**
   * queued -> running, and creates the job's step records as `pending` in
   * the same transaction. Safe to repeat.
   */
  markRunning(jobId: string): Promise<void>;
  /** running -> succeeded. No-op if the job is not `running`. */
  markSucceeded(jobId: string): Promise<void>;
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
  promoteSource(jobId: string): Promise<void>;
  /**
   * Reads the source file's metadata and stores it on the job, so even a job
   * that fails later shows it. Fails with type `UnsupportedMedia` (not
   * retryable) when it is not audio or video.
   */
  probeMedia(jobId: string): Promise<MediaMetadata>;
}

export type JobActivities = JobStatusActivitiesApi & MediaActivitiesApi;
