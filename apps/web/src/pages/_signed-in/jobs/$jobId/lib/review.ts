import {
  type ReviewDecision,
  type ReviewRequest,
  ReviewRequestSchema,
} from '@repo/contracts/jobs';

export type ReviewCheck =
  | { ok: true; request: ReviewRequest }
  | { ok: false; message: string };

/**
 * Checks a decision with the API's own schema before sending it: a
 * rejection needs a note, and a blank note counts as none. Approving sends
 * the note only when one was written.
 */
export function checkReview(
  decision: ReviewDecision,
  note: string,
): ReviewCheck {
  const trimmed = note.trim();
  const parsed = ReviewRequestSchema.safeParse({
    decision,
    note: trimmed === '' ? undefined : trimmed,
  });
  return parsed.success
    ? { ok: true, request: parsed.data }
    : {
        ok: false,
        message: parsed.error.issues[0]?.message ?? 'Invalid review',
      };
}
