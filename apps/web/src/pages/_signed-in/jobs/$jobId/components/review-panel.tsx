import type { JobDetail, ReviewDecision } from '@repo/contracts/jobs';
import { REVIEW_NOTE_MAX_LENGTH } from '@repo/contracts/jobs';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { jobKeys, reviewJob } from '~/api/jobs';
import { Button } from '~/components/ui/button';
import { Label } from '~/components/ui/label';
import { Textarea } from '~/components/ui/textarea';
import { formatDateTime, formatMetadataSummary } from '../../lib/format';
import { checkReview } from '../lib/review';

/**
 * QC review (design D9, D13): Approve, or Reject with a required note. These
 * are the only controls that change a job. The outputs to watch are passed
 * in as children, so they sit with the decision.
 */
export function ReviewPanel({
  job,
  children,
}: {
  job: JobDetail;
  children: React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const review = useMutation({
    mutationFn: (decision: ReviewDecision) => {
      const checked = checkReview(decision, note);
      if (!checked.ok) throw new Error(checked.message);
      return reviewJob(job.id, checked.request);
    },
    onSuccess: async ({ recorded, job: updated }) => {
      // Not recorded yet: `updated` is the job as it was, and a live update
      // may already have brought a newer one.
      if (recorded) {
        queryClient.setQueryData(jobKeys.detail(job.id), updated);
      }
      await queryClient.invalidateQueries({ queryKey: jobKeys.list() });
    },
  });

  // Accepted: this panel goes away once the job is no longer awaiting review.
  const saving = review.data?.recorded === false;

  function submit(decision: ReviewDecision) {
    const checked = checkReview(decision, note);
    if (!checked.ok) {
      // Nothing is sent: the form asks for the note.
      setNoteError(checked.message);
      return;
    }
    setNoteError(null);
    review.mutate(decision);
  }

  return (
    <section
      data-testid="review-panel"
      className="space-y-4 rounded-xl p-4 ring-1 ring-amber-500/40"
    >
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">Review</h2>
        <p className="text-sm text-muted-foreground">
          Watch the outputs, then approve the job or reject it with a note.
          {job.metadata && <> Media: {formatMetadataSummary(job.metadata)}.</>}
        </p>
      </div>

      {children}

      <div className="space-y-2">
        <Label htmlFor="review-note">Note (required to reject)</Label>
        <Textarea
          id="review-note"
          data-testid="review-note"
          value={note}
          maxLength={REVIEW_NOTE_MAX_LENGTH}
          aria-invalid={noteError !== null}
          onChange={(event) => {
            setNote(event.target.value);
            setNoteError(null);
          }}
        />
        {noteError && (
          <p
            role="alert"
            data-testid="review-note-error"
            className="text-sm text-destructive"
          >
            {noteError}
          </p>
        )}
      </div>

      {review.error && (
        <p role="alert" className="text-sm text-destructive">
          {review.error.message}
        </p>
      )}

      {saving && (
        <p
          role="status"
          data-testid="review-saving"
          className="text-sm text-muted-foreground"
        >
          Decision received, saving... This page updates by itself.
        </p>
      )}

      <div className="flex gap-3">
        <Button
          data-testid="review-approve"
          disabled={review.isPending || saving}
          onClick={() => submit('approve')}
        >
          Approve
        </Button>
        <Button
          data-testid="review-reject"
          variant="destructive"
          disabled={review.isPending || saving}
          onClick={() => submit('reject')}
        >
          Reject
        </Button>
      </div>
    </section>
  );
}

/** The decision once made: who decided is not shown (single user). */
export function ReviewResult({
  review,
}: {
  review: NonNullable<JobDetail['review']>;
}) {
  const approved = review.decision === 'approve';
  return (
    <section
      data-testid="review-result"
      className="space-y-1 rounded-xl p-4 text-sm ring-1 ring-foreground/10"
    >
      <p>
        <span className="font-medium">
          {approved ? 'Approved' : 'Rejected'}
        </span>{' '}
        <span className="text-muted-foreground">
          on {formatDateTime(review.reviewedAt)}
        </span>
      </p>
      {review.note && (
        <p data-testid="review-result-note" className="whitespace-pre-wrap">
          {review.note}
        </p>
      )}
    </section>
  );
}
