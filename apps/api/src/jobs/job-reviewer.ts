import { Inject, Injectable } from '@nestjs/common';
import {
  REVIEW_REFUSALS,
  SUBMIT_REVIEW_UPDATE,
  type SubmitReviewInput,
} from '@repo/contracts/processing';
import {
  ApplicationFailure,
  Client,
  WorkflowNotFoundError,
  WorkflowUpdateFailedError,
} from '@temporalio/client';
import { TEMPORAL_CLIENT } from '../temporal/temporal.module.js';

/** How long a review waits for the workflow to record it. */
export const REVIEW_DEADLINE_MS = 10_000;

/** Why a review was not recorded. */
export type ReviewRefusal = 'not-awaiting-review' | 'note-required';

export class ReviewRefusedError extends Error {
  override readonly name = 'ReviewRefusedError';
  constructor(readonly reason: ReviewRefusal) {
    super(reason);
  }
}

/**
 * Sends a QC decision to the job's run as the `submitReview` Workflow Update
 * (add-processing-pipeline design D13) and waits until the workflow has
 * recorded it. A seam between the jobs service and Temporal, so it can be
 * unit tested with a fake client.
 *
 * Throws ReviewRefusedError when the workflow refuses the decision, or when
 * the job has no open run (it completed, or never started). Anything else,
 * such as Temporal being unreachable, is thrown as is.
 */
@Injectable()
export class JobReviewer {
  constructor(@Inject(TEMPORAL_CLIENT) private readonly client: Client) {}

  async submit(jobId: string, review: SubmitReviewInput): Promise<void> {
    try {
      await this.client.connection.withDeadline(
        Date.now() + REVIEW_DEADLINE_MS,
        () =>
          // Workflow ID = job id (walking-skeleton D5).
          this.client.workflow
            .getHandle(jobId)
            .executeUpdate(SUBMIT_REVIEW_UPDATE, { args: [review] }),
      );
    } catch (err) {
      throw refusalOf(err) ?? err;
    }
  }
}

function refusalOf(err: unknown): ReviewRefusedError | undefined {
  if (err instanceof WorkflowNotFoundError) {
    return new ReviewRefusedError('not-awaiting-review');
  }
  if (
    err instanceof WorkflowUpdateFailedError &&
    err.cause instanceof ApplicationFailure
  ) {
    if (err.cause.type === REVIEW_REFUSALS.notAwaitingReview) {
      return new ReviewRefusedError('not-awaiting-review');
    }
    if (err.cause.type === REVIEW_REFUSALS.noteRequired) {
      return new ReviewRefusedError('note-required');
    }
  }
  return undefined;
}
