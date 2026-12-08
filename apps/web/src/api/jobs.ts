import { type Job, JobListResponseSchema } from '@repo/contracts/jobs';
import { queryOptions } from '@tanstack/react-query';
import { api } from './client';

// Read-only: the UI lists jobs but never creates or changes them (jobs are
// started through POST /jobs). Responses are parsed against @repo/contracts.

/** How often the jobs list refreshes (design D11). */
export const JOBS_REFETCH_INTERVAL_MS = 2000;

export const jobKeys = {
  all: ['jobs'] as const,
  list: () => [...jobKeys.all, 'list'] as const,
};

export async function listJobs(): Promise<Job[]> {
  const data = await api.get('jobs').json();
  return JobListResponseSchema.parse(data).jobs;
}

// Polls while the page is open; TanStack Query pauses polling while the tab
// is hidden. Jobs can be created elsewhere at any time, so polling does not
// stop when every listed job is final.
export const jobsQueryOptions = () =>
  queryOptions({
    queryKey: jobKeys.list(),
    queryFn: listJobs,
    refetchInterval: JOBS_REFETCH_INTERVAL_MS,
  });
