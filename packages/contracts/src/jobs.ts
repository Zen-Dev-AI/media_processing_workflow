import { z } from 'zod';
import { MediaMetadataSchema } from './uploads.js';

// Lifecycle: queued -> running -> succeeded | failed (queued -> failed when
// processing cannot be started after retries). `succeeded` and `failed` are
// final. Jobs are created from finished uploads (see uploads.ts).
export const JOB_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'failed',
] as const;
export const JobStatusSchema = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof JobStatusSchema>;

// Error messages are a single human-readable line, never a stack trace.
export const JOB_ERROR_MESSAGE_MAX_LENGTH = 500;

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
  /** What processing found in the source; null until the job succeeds. */
  metadata: MediaMetadataSchema.nullable(),
});
export type Job = z.infer<typeof JobSchema>;

export const JobResponseSchema = z.object({
  job: JobSchema,
});
export type JobResponse = z.infer<typeof JobResponseSchema>;

export const JobListResponseSchema = z.object({
  jobs: z.array(JobSchema),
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
