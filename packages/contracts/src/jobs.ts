import { z } from 'zod';

// Lifecycle: queued -> running -> succeeded | failed (queued -> failed when
// processing cannot be started). `succeeded` and `failed` are final.
export const JOB_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'failed',
] as const;
export const JobStatusSchema = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof JobStatusSchema>;

// TEMPORARY: drives the placeholder processing step so the failure path can
// be exercised end to end. Replaced by real job input (a media file
// reference) in a later change.
export const JobScenarioSchema = z.enum(['succeed', 'fail']);
export type JobScenario = z.infer<typeof JobScenarioSchema>;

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
});
export type Job = z.infer<typeof JobSchema>;

// A request with no body at all is valid: `prefault` parses `{}` through the
// schema, so `scenario` still gets its default. (`.default({})` would return
// `{}` as-is, without the inner default.)
export const CreateJobRequestSchema = z
  .object({
    scenario: JobScenarioSchema.default('succeed'),
  })
  .prefault({});
export type CreateJobRequest = z.infer<typeof CreateJobRequestSchema>;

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

export const ProcessJobInputSchema = z.object({
  jobId: z.uuid(),
  scenario: JobScenarioSchema,
});
export type ProcessJobInput = z.infer<typeof ProcessJobInputSchema>;
