import { z } from 'zod';

// The job change stream, GET /job-events (add-live-job-updates design D4,
// D5, D8; improve-live-update-efficiency D3). Events only say which job
// changed and which parts of it; clients read the job through the jobs
// endpoints.

/** Sent soon after a job or one of its steps changes. */
export const JOB_CHANGED_EVENT = 'job-changed';

/**
 * Sent when the API may have missed changes (its listener reconnected):
 * clients refetch every job they show. Its data is `{}`.
 */
export const RESYNC_EVENT = 'resync';

/**
 * What changed: `job` is the job itself (the fields the jobs list shows),
 * `steps` one or more of its steps, progress included.
 */
export const JOB_CHANGE_PARTS = ['job', 'steps'] as const;
export const JobChangePartSchema = z.enum(JOB_CHANGE_PARTS);
export type JobChangePart = z.infer<typeof JobChangePartSchema>;

/** The data of a `job-changed` event. */
export const JobChangedEventSchema = z.object({
  jobId: z.uuid(),
  parts: z
    .array(JobChangePartSchema)
    .min(1)
    .refine((parts) => new Set(parts).size === parts.length, {
      message: 'Duplicate parts',
    }),
});
export type JobChangedEvent = z.infer<typeof JobChangedEventSchema>;

/** A job event as both apps handle it, after parsing. */
export type JobEvent =
  | ({ type: typeof JOB_CHANGED_EVENT } & JobChangedEvent)
  | { type: typeof RESYNC_EVENT };
