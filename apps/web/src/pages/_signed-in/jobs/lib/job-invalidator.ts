import type { QueryClient } from '@tanstack/react-query';
import type { JobStreamEvent } from '~/api/job-events';
import { jobKeys } from '~/api/jobs';

/** Events closer together than this cause one refetch (add-live-job-updates D8). */
export const INVALIDATE_BATCH_MS = 250;

/**
 * Turns job events into refetches. `job-changed` refetches the jobs list and
 * that job's page; `resync` refetches every job query. Only queries a page
 * shows (mounted) refetch, so a job page ignores other jobs' events.
 *
 * Events are batched for 250 ms: transcodes record progress every few
 * seconds per step, several steps at once. Refetches run with
 * `cancelRefetch: false`, so a fetch in flight completes instead of being
 * restarted by every event.
 */
export function createJobInvalidator(
  queryClient: Pick<QueryClient, 'invalidateQueries'>,
  delayMs = INVALIDATE_BATCH_MS,
) {
  let changed = new Set<string>();
  let resync = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    timer = undefined;
    const options = { cancelRefetch: false };
    if (resync) {
      void queryClient.invalidateQueries({ queryKey: jobKeys.all }, options);
    } else {
      void queryClient.invalidateQueries({ queryKey: jobKeys.list() }, options);
      for (const jobId of changed) {
        void queryClient.invalidateQueries(
          { queryKey: jobKeys.detail(jobId) },
          options,
        );
      }
    }
    changed = new Set();
    resync = false;
  };

  return {
    onEvent: (event: JobStreamEvent) => {
      if (event.type === 'resync') resync = true;
      else changed.add(event.jobId);
      timer ??= setTimeout(flush, delayMs);
    },
    /** Drops pending refetches (the page is leaving). */
    dispose: () => {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
