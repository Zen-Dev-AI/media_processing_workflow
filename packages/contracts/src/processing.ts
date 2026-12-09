// The processJob workflow's contract with the API and the worker
// (add-processing-pipeline design D6 and D13). Zod-free like steps.ts,
// because the workflow imports it inside Temporal's sandbox.

/** The Workflow Update the API sends with a QC decision. */
export const SUBMIT_REVIEW_UPDATE = 'submitReview';

export interface SubmitReviewInput {
  decision: 'approve' | 'reject';
  /** Required to reject (1-1000 characters); optional to approve. */
  note: string | null;
  /** The signed-in user who decided. */
  reviewerId: string;
}

/** What a processJob run returns once the job is reviewed. */
export interface ProcessJobResult {
  status: 'succeeded' | 'rejected';
  note: string | null;
}

/** `ApplicationFailure` types the review Update's validator refuses with. */
export const REVIEW_REFUSALS = {
  /** Outputs still being made, or a decision already accepted: API 409. */
  notAwaitingReview: 'NotAwaitingReview',
  /** A rejection without a note: API 400. */
  noteRequired: 'NoteRequired',
} as const;

/**
 * The task queue transcode activities run on, derived from the main one
 * (`media-processing` -> `media-processing-transcode`). Derived rather than
 * configured, because workflow code cannot read settings and the API, which
 * starts runs, has no need to know it.
 */
export function transcodeTaskQueue(mainTaskQueue: string): string {
  return `${mainTaskQueue}-transcode`;
}
