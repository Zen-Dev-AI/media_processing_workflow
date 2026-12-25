import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  type ProcessJobResult,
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

/** How long a review waits for the workflow to accept or refuse it. */
export const REVIEW_ACCEPT_DEADLINE_MS = 10_000;

/** How long an accepted review waits for the workflow to record it. */
export const REVIEW_RECORD_DEADLINE_MS = 3_000;

/**
 * `recorded`: the job has its final status. `accepted`: the workflow has the
 * decision and will record it, but had not when the wait ended.
 */
export type ReviewOutcome = 'recorded' | 'accepted';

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
 * (add-processing-pipeline design D13), waits until the workflow has accepted
 * it, then briefly for it to be recorded (confirm-accepted-reviews D1). A seam
 * between the jobs service and Temporal, so it can be unit tested with a fake
 * client.
 *
 * Throws ReviewRefusedError when the workflow refuses the decision, or when
 * the job has no open run (it completed, or never started). Anything else,
 * such as no answer in time or Temporal being unreachable, is thrown as is:
 * the decision may still go through, and is safe to send again.
 */
@Injectable()
export class JobReviewer {
  constructor(@Inject(TEMPORAL_CLIENT) private readonly client: Client) {}

  async submit(
    jobId: string,
    review: SubmitReviewInput,
  ): Promise<ReviewOutcome> {
    const { connection, workflow } = this.client;
    try {
      const update = await connection.withDeadline(
        Date.now() + REVIEW_ACCEPT_DEADLINE_MS,
        () =>
          // Workflow ID = job id (walking-skeleton D5).
          workflow
            .getHandle(jobId)
            .startUpdate<ProcessJobResult, [SubmitReviewInput]>(
              SUBMIT_REVIEW_UPDATE,
              {
                args: [review],
                updateId: reviewUpdateId(review),
                waitForStage: 'ACCEPTED',
              },
            ),
      );
      return await connection.withDeadline(
        Date.now() + REVIEW_RECORD_DEADLINE_MS,
        () =>
          update.result().then(
            () => 'recorded',
            (err: unknown) => {
              // A refusal arrives here: startUpdate returns normally for one.
              if (err instanceof WorkflowUpdateFailedError) throw err;
              // Only reading the result failed. The decision is in the run's
              // history, so it will be recorded.
              return 'accepted';
            },
          ),
      );
    } catch (err) {
      throw refusalOf(err) ?? err;
    }
  }
}

/**
 * The same decision sent again gets the same ID, so it joins the first one.
 * Anything different must get another ID: Temporal ignores the arguments of
 * an ID it already has, and would answer a reject with the earlier approve.
 */
export function reviewUpdateId(review: SubmitReviewInput): string {
  const { decision, note, reviewerId } = review;
  return createHash('sha256')
    .update(JSON.stringify([decision, note, reviewerId]))
    .digest('hex');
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
