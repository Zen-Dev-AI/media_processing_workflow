import {
  isFinalJobStatus,
  type Job,
  type JobDetail,
  JobDetailResponseSchema,
  JobListResponseSchema,
  type JobStatus,
  type ReviewRequest,
} from '@repo/contracts/jobs';
import { queryOptions } from '@tanstack/react-query';
import { HTTPError } from 'ky';
import { api } from './client';

// Jobs are created by finished uploads (see uploads.ts); the only change the
// UI makes to a job is its review. Responses are parsed against
// @repo/contracts.

/**
 * How often the jobs list and a job page refresh while the job event stream
 * is not open (add-processing-pipeline D9, D11; add-live-job-updates D9).
 * While it is open, events trigger the refetches instead.
 */
export const JOBS_REFETCH_INTERVAL_MS = 2000;

export const jobKeys = {
  all: ['jobs'] as const,
  list: () => [...jobKeys.all, 'list'] as const,
  detail: (id: string) => [...jobKeys.all, 'detail', id] as const,
};

export async function listJobs(): Promise<Job[]> {
  const data = await api.get('jobs').json();
  return JobListResponseSchema.parse(data).jobs;
}

/**
 * How often the jobs list refetches: never while the event stream is open
 * (`live`), every 2 s otherwise. Jobs can be created elsewhere at any time,
 * so polling does not stop when every listed job is final.
 */
export function jobsRefetchInterval(live: boolean): number | false {
  return live ? false : JOBS_REFETCH_INTERVAL_MS;
}

// TanStack Query pauses polling while the tab is hidden.
export const jobsQueryOptions = (live = false) =>
  queryOptions({
    queryKey: jobKeys.list(),
    queryFn: listJobs,
    refetchInterval: jobsRefetchInterval(live),
  });

/** Thrown by `getJob` when the API answers 404. */
export class JobNotFoundError extends Error {
  override readonly name = 'JobNotFoundError';
  constructor() {
    super('Job not found');
  }
}

export async function getJob(id: string): Promise<JobDetail> {
  try {
    const data = await api.get(`jobs/${encodeURIComponent(id)}`).json();
    return JobDetailResponseSchema.parse(data).job;
  } catch (err) {
    if (err instanceof HTTPError && err.response.status === 404) {
      throw new JobNotFoundError();
    }
    throw err;
  }
}

/**
 * How often a job page refetches: never while the event stream is open
 * (`live`), otherwise every 2 s until the job is final. `awaiting_review` is
 * not final, so a decision made elsewhere shows up. Before the first answer
 * (`undefined`) it polls too.
 */
export function jobDetailRefetchInterval(
  status: JobStatus | undefined,
  live = false,
): number | false {
  if (live) return false;
  return status && isFinalJobStatus(status) ? false : JOBS_REFETCH_INTERVAL_MS;
}

export const jobDetailQueryOptions = (id: string, live = false) =>
  queryOptions({
    queryKey: jobKeys.detail(id),
    queryFn: () => getJob(id),
    refetchInterval: (query) =>
      query.state.error instanceof JobNotFoundError
        ? false
        : jobDetailRefetchInterval(query.state.data?.status, live),
    // An unknown job stays unknown: no retries.
    retry: (failureCount, error) =>
      !(error instanceof JobNotFoundError) && failureCount < 3,
  });

/** `POST /jobs/:id/review`: answers with the job as it now is. */
export async function reviewJob(
  id: string,
  review: ReviewRequest,
): Promise<JobDetail> {
  const data = await api
    .post(`jobs/${encodeURIComponent(id)}/review`, { json: review })
    .json();
  return JobDetailResponseSchema.parse(data).job;
}
