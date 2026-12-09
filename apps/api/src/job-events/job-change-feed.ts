import type { JobEvent } from '@repo/contracts/job-events';
import type { Observable } from 'rxjs';

/**
 * What the feed reports (add-live-job-updates design D3, D5): a changed job,
 * or `resync` when changes may have been missed.
 */
export type JobFeedEvent = JobEvent;

/**
 * Job and step changes, as announced by the database triggers (D2). One
 * feed per API instance, shared by every open stream.
 */
export interface JobChangeFeed {
  readonly events$: Observable<JobFeedEvent>;
}

export const JOB_CHANGE_FEED = Symbol('JOB_CHANGE_FEED');
