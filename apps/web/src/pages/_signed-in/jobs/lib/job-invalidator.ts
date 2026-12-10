import type { QueryClient } from '@tanstack/react-query';
import type { JobStreamEvent } from '~/api/job-events';
import { jobKeys } from '~/api/jobs';

/** Events closer together than this cause one refetch (add-live-job-updates D8). */
const INVALIDATE_BATCH_MS = 250;

/**
 * Turns job events into refetches. `job-changed` refetches that job's page,
 * and the jobs list only when its parts include `job`: the list shows no
 * step fields, and steps record progress every few seconds
 * (improve-live-update-efficiency D4). `resync` refetches every job query.
 * Only queries a page shows (mounted) refetch, so a job page ignores other
 * jobs' events.
 *
 * Events are batched for INVALIDATE_BATCH_MS: transcodes record progress
 * every few seconds per step, several steps at once.
 *
 * Every refetch must start after the change it follows, or it can return
 * the old state with nothing left to correct it. So refetches cancel any
 * fetch already running (it may have read before the change), and a batch
 * waits for the previous batch's refetches to finish instead of cancelling
 * them, so a steady stream of events cannot keep restarting them.
 */
export function createJobInvalidator(
  queryClient: Pick<QueryClient, 'invalidateQueries'>,
) {
  let changed = new Set<string>();
  let listChanged = false;
  let resync = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refetching = false;
  let disposed = false;

  const flush = () => {
    timer = undefined;
    if (refetching || disposed) return; // runs again when the refetch ends
    if (!resync && changed.size === 0) return;
    const keys = resync
      ? [jobKeys.all]
      : [
          ...(listChanged ? [jobKeys.list()] : []),
          ...[...changed].map((id) => jobKeys.detail(id)),
        ];
    changed = new Set();
    listChanged = false;
    resync = false;
    refetching = true;
    void Promise.allSettled(
      keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    ).then(() => {
      refetching = false;
      flush();
    });
  };

  return {
    onEvent: (event: JobStreamEvent) => {
      if (event.type === 'resync') {
        resync = true;
      } else {
        changed.add(event.jobId);
        if (event.parts.includes('job')) listChanged = true;
      }
      timer ??= setTimeout(flush, INVALIDATE_BATCH_MS);
    },
    /** Drops pending refetches (the page is leaving). */
    dispose: () => {
      disposed = true;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
