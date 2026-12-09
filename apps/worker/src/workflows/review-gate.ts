// Pure and deterministic: safe to call from workflow code.
import {
  REVIEW_REFUSALS,
  type SubmitReviewInput,
} from '@repo/contracts/processing';
import { ApplicationFailure } from '@temporalio/common';

export interface ReviewGate {
  /** The outputs are ready and the job is waiting for a decision. */
  awaitingReview: boolean;
  /** A decision was already accepted. */
  decided: boolean;
}

/**
 * Why the `submitReview` Update must be refused, or `undefined` to accept it
 * (add-processing-pipeline design D13). The API maps the failure's type to
 * an HTTP status.
 */
export function reviewRefusal(
  gate: ReviewGate,
  review: Pick<SubmitReviewInput, 'decision' | 'note'>,
): ApplicationFailure | undefined {
  if (!gate.awaitingReview || gate.decided) {
    return ApplicationFailure.create({
      type: REVIEW_REFUSALS.notAwaitingReview,
      message: 'The job is not awaiting review',
    });
  }
  if (review.decision === 'reject' && !review.note?.trim()) {
    return ApplicationFailure.create({
      type: REVIEW_REFUSALS.noteRequired,
      message: 'A note is required to reject',
    });
  }
  return undefined;
}
