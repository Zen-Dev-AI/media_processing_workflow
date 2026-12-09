import {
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

/** How long the page keeps checking after starting a move. */
export const MOVE_START_WINDOW_MS = 60_000;

/**
 * Polls every 5 s while a move runs. Right after the user starts one, SQS
 * may still report the previous move (and an approximate count), so the
 * page also polls for up to a minute after the start while events remain.
 */
export function setAsideRefetchInterval(
  data: SetAsideEventsResponse | undefined,
  moveStartedAt: number | null,
  now: number = Date.now(),
): number | false {
  if (data?.move?.status === 'running') return MOVE_REFETCH_INTERVAL_MS;
  const justStarted =
    moveStartedAt !== null && now - moveStartedAt < MOVE_START_WINDOW_MS;
  return justStarted && (data?.count ?? 0) > 0
    ? MOVE_REFETCH_INTERVAL_MS
    : false;
}

/** `moveStartedAt`: when this page last started a move, or null. */
export const setAsideEventsQueryOptions = (moveStartedAt: number | null) =>
  queryOptions({
    queryKey: setAsideEventKeys.all,
    queryFn: listSetAsideEvents,
    refetchInterval: (query) =>
      setAsideRefetchInterval(query.state.data, moveStartedAt),
  });
