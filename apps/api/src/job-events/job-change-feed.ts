import type { Observable } from 'rxjs';

/** What the feed reports (add-live-job-updates design D3, D5). */
export type JobFeedEvent =
  | { type: 'job-changed'; jobId: string }
  /** Changes may have been missed: clients should refetch everything. */
  | { type: 'resync' };

/**
 * Job and step changes, as announced by the database triggers (D2). One
 * feed per API instance, shared by every open stream.
 */
export interface JobChangeFeed {
  readonly events$: Observable<JobFeedEvent>;
}

export const JOB_CHANGE_FEED = Symbol('JOB_CHANGE_FEED');
