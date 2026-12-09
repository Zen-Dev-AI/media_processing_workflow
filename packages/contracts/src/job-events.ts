import { z } from 'zod';

// The job change stream, GET /job-events (add-live-job-updates design D4,
// D5, D8). Events only say which job changed; clients read the job through
// the jobs endpoints.

/** Sent soon after a job or one of its steps changes. */
export const JOB_CHANGED_EVENT = 'job-changed';

/**
 * Sent when the API may have missed changes (its listener reconnected):
 * clients refetch every job they show. Its data is `{}`.
 */
export const RESYNC_EVENT = 'resync';

/** A job event as both apps handle it, after parsing. */
export type JobEvent =
  | { type: typeof JOB_CHANGED_EVENT; jobId: string }
  | { type: typeof RESYNC_EVENT };

/** The data of a `job-changed` event. */
export const JobChangedEventSchema = z.object({
  jobId: z.uuid(),
});
export type JobChangedEvent = z.infer<typeof JobChangedEventSchema>;
