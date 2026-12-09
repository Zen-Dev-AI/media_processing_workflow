import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { jobEventStream } from '~/api/job-events';
import { createJobInvalidator } from '../lib/job-invalidator';

/**
 * Follows the shared job event stream while the page is mounted
 * (add-live-job-updates D8, D9) and refetches job queries on its events.
 * Returns whether the stream is open: pages pass it to their query options,
 * which poll only while it is not.
 */
export function useJobEventStream(): boolean {
  const queryClient = useQueryClient();

  useEffect(() => {
    const invalidator = createJobInvalidator(queryClient);
    const unsubscribe = jobEventStream.subscribe(invalidator.onEvent);
    return () => {
      unsubscribe();
      invalidator.dispose();
    };
  }, [queryClient]);

  const state = useSyncExternalStore(
    jobEventStream.subscribeState,
    jobEventStream.getState,
  );
  return state === 'open';
}
