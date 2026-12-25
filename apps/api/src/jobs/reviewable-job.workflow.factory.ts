import {
  type ProcessJobResult,
  REVIEW_REFUSALS,
  SUBMIT_REVIEW_UPDATE,
  type SubmitReviewInput,
} from '@repo/contracts/processing';
import {
  ApplicationFailure,
  condition,
  defineSignal,
  defineUpdate,
  setHandler,
} from '@temporalio/workflow';

// Stands in for the worker's processJob, which the API can't import: the same
// Update with the same refusals (apps/worker/src/workflows/review-gate.ts),
// but "saving" ends when the test says so. Test code only: `*.factory.ts`
// files are left out of the build.

/** Tells the run that the database takes writes again. */
export const DATABASE_IS_UP = 'databaseIsUp';

export async function reviewableJob(input: {
  databaseIsUp: boolean;
}): Promise<ProcessJobResult> {
  let databaseIsUp = input.databaseIsUp;
  let decision: SubmitReviewInput | undefined;
  let result: ProcessJobResult | undefined;
  const refuse = (type: string) =>
    ApplicationFailure.create({ type, message: type });

  setHandler(defineSignal(DATABASE_IS_UP), () => {
    databaseIsUp = true;
  });
  setHandler(
    defineUpdate<ProcessJobResult, [SubmitReviewInput]>(SUBMIT_REVIEW_UPDATE),
    async (review) => {
      decision = review;
      await condition(() => databaseIsUp);
      result = {
        status: review.decision === 'approve' ? 'succeeded' : 'rejected',
        note: review.note,
      };
      return result;
    },
    {
      validator: (review) => {
        if (decision) throw refuse(REVIEW_REFUSALS.notAwaitingReview);
        if (review.decision === 'reject' && !review.note) {
          throw refuse(REVIEW_REFUSALS.noteRequired);
        }
      },
    },
  );
  await condition(() => result !== undefined);
  return result!;
}
