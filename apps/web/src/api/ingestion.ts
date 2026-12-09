import {
  type MoveStatus,
  type SetAsideEventsResponse,
  SetAsideEventsResponseSchema,
} from '@repo/contracts/uploads';
import { queryOptions } from '@tanstack/react-query';
import { api } from './client';

// Upload events set aside in the dead-letter queue (add-processing-pipeline
// design D11): list them and move them all back for handling.

/** How often the page refreshes while a move is running. */
export const MOVE_REFETCH_INTERVAL_MS = 5000;

export const setAsideEventKeys = {
  all: ['set-aside-events'] as const,
};

export async function listSetAsideEvents(): Promise<SetAsideEventsResponse> {
  const data = await api.get('ingestion/set-aside-events').json();
  return SetAsideEventsResponseSchema.parse(data);
}

/** Starts moving every set-aside event back; the API answers 202, or 409. */
export async function redriveSetAsideEvents(): Promise<void> {
  await api.post('ingestion/set-aside-events/redrive');
}

/** Polls every 5 s while a move runs, otherwise not at all. */
export function setAsideRefetchInterval(
  moveStatus: MoveStatus | undefined,
): number | false {
  return moveStatus === 'running' ? MOVE_REFETCH_INTERVAL_MS : false;
}

export const setAsideEventsQueryOptions = () =>
  queryOptions({
    queryKey: setAsideEventKeys.all,
    queryFn: listSetAsideEvents,
    refetchInterval: (query) =>
      setAsideRefetchInterval(query.state.data?.move?.status),
  });
