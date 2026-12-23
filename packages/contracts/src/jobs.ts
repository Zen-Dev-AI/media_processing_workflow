import { z } from 'zod';
import { STEP_NAMES, STEP_STATUSES } from './steps.js';
import { MediaMetadataSchema } from './uploads.js';

// Lifecycle: queued -> running -> awaiting_review -> succeeded | rejected.
// A job fails instead (running -> failed) when a step fails, and
// queued -> failed when processing cannot be started after retries.
// `succeeded` (approved), `rejected` and `failed` are final. Jobs are created
// from finished uploads (see uploads.ts); the review gate is design D13 of
// openspec/changes/add-processing-pipeline.
export const JOB_STATUSES = [
  'queued',
  'running',
  'awaiting_review',
  'succeeded',
  'rejected',
  'failed',
] as const;
export const JobStatusSchema = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof JobStatusSchema>;

/** Statuses a job never leaves. */
export const FINAL_JOB_STATUSES: readonly JobStatus[] = [
  'succeeded',
  'rejected',
  'failed',
];

export function isFinalJobStatus(status: JobStatus): boolean {
  return FINAL_JOB_STATUSES.includes(status);
}

/** Statuses a job can still leave: every status that is not final. */
export const OPEN_JOB_STATUSES: readonly JobStatus[] = JOB_STATUSES.filter(
  (status) => !isFinalJobStatus(status),
);

// Error messages are a single human-readable line, never a stack trace.
export const JOB_ERROR_MESSAGE_MAX_LENGTH = 500;

export const REVIEW_DECISIONS = ['approve', 'reject'] as const;
export const ReviewDecisionSchema = z.enum(REVIEW_DECISIONS);
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;

export const REVIEW_NOTE_MAX_LENGTH = 1000;

/** A QC decision on a job's outputs. */
export const ReviewSchema = z.object({
  decision: ReviewDecisionSchema,
  note: z.string().max(REVIEW_NOTE_MAX_LENGTH).nullable(),
  reviewedAt: z.iso.datetime(),
});
export type Review = z.infer<typeof ReviewSchema>;

/** Body of `POST /jobs/:id/review`: approve, or reject with a note. */
export const ReviewRequestSchema = z
  .object({
    decision: ReviewDecisionSchema,
    note: z
      .string()
      .trim()
      .min(1, { error: 'The note cannot be empty' })
      .max(REVIEW_NOTE_MAX_LENGTH)
      .optional(),
  })
  .refine(
    (review) => review.decision !== 'reject' || review.note !== undefined,
    {
      error: 'A note is required to reject',
      path: ['note'],
    },
  );
export type ReviewRequest = z.infer<typeof ReviewRequestSchema>;

export const JobSchema = z.object({
  id: z.uuid(),
  status: JobStatusSchema,
  errorMessage: z.string().max(JOB_ERROR_MESSAGE_MAX_LENGTH).nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
  /** The uploaded file this job processes. */
  source: z.object({
    filename: z.string().min(1),
    sizeBytes: z.int().positive(),
    contentType: z.string().min(1),
  }),
  /** What processing found in the source; null until `probe` has run. */
  metadata: MediaMetadataSchema.nullable(),
  /** The QC decision; null until the job is reviewed. */
  review: ReviewSchema.nullable(),
});
export type Job = z.infer<typeof JobSchema>;

export const JobResponseSchema = z.object({
  job: JobSchema,
});
export type JobResponse = z.infer<typeof JobResponseSchema>;

export const StepNameSchema = z.enum(STEP_NAMES);
export const StepStatusSchema = z.enum(STEP_STATUSES);

/** One processing step of a job (design D2, D8). */
export const StepSchema = z.object({
  name: StepNameSchema,
  status: StepStatusSchema,
  /** The attempt number; 0 until the step first runs. */
  attempt: z.int().nonnegative(),
  /** Percentage done while a transcode step runs, else null. */
  progress: z.int().min(0).max(100).nullable(),
  startedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
  errorMessage: z.string().max(JOB_ERROR_MESSAGE_MAX_LENGTH).nullable(),
});
export type Step = z.infer<typeof StepSchema>;

/** Where to fetch a job's outputs; null where an output does not exist. */
export const JobOutputsSchema = z.object({
  /** Short-lived signed link to the JPEG thumbnail. */
  thumbnailUrl: z.url().nullable(),
  /** Short-lived signed link to the preview, and its content type. */
  preview: z
    .object({
      url: z.url(),
      contentType: z.string().min(1),
    })
    .nullable(),
  /** API-relative path of the HLS master playlist, e.g. `/jobs/<id>/hls/master.m3u8`. */
  hlsMasterPath: z.string().startsWith('/').nullable(),
  /** Short-lived signed link to the WebVTT captions, and their language. */
  captions: z
    .object({
      url: z.url(),
      /** Language tag Transcribe detected, e.g. `en-US`. */
      language: z.string().min(1),
    })
    .nullable(),
});
export type JobOutputs = z.infer<typeof JobOutputsSchema>;

/** A job with its steps (in step order) and outputs: `GET /jobs/:id`. */
export const JobDetailSchema = JobSchema.extend({
  steps: z.array(StepSchema),
  outputs: JobOutputsSchema,
});
export type JobDetail = z.infer<typeof JobDetailSchema>;

export const JobDetailResponseSchema = z.object({
  job: JobDetailSchema,
});
export type JobDetailResponse = z.infer<typeof JobDetailResponseSchema>;

/** Jobs per page of `GET /jobs` unless `limit` says otherwise. */
export const JOB_LIST_DEFAULT_LIMIT = 50;
export const JOB_LIST_MAX_LIMIT = 100;

/**
 * `GET /jobs` query (harden-for-growth D2): newest first, one page at a
 * time. `cursor` is the `nextCursor` of the previous page; treat it as
 * opaque.
 */
export const JobListQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(JOB_LIST_MAX_LIMIT)
    .default(JOB_LIST_DEFAULT_LIMIT),
  cursor: z.uuid().optional(),
});
export type JobListQuery = z.infer<typeof JobListQuerySchema>;

export const JobListResponseSchema = z.object({
  jobs: z.array(JobSchema),
  /** Pass as `cursor` for the next page; `null` on the last page. */
  nextCursor: z.uuid().nullable(),
});
export type JobListResponse = z.infer<typeof JobListResponseSchema>;

// Temporal workflow contract shared by the API (which starts the workflow by
// name) and the worker (which implements it). Workflow ID = job id.
export const PROCESS_JOB_WORKFLOW = 'processJob';

// Storage keys are derived from the job id (see uploads.ts), so the id is
// the only input.
export const ProcessJobInputSchema = z.object({
  jobId: z.uuid(),
});
export type ProcessJobInput = z.infer<typeof ProcessJobInputSchema>;
