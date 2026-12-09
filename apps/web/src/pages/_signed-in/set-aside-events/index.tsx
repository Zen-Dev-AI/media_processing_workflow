import type {
  SetAsideEvent,
  SetAsideEventsResponse,
} from '@repo/contracts/uploads';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import {
  MOVE_START_WINDOW_MS,
  redriveSetAsideEvents,
  setAsideEventKeys,
  setAsideEventsQueryOptions,
} from '~/api/ingestion';
import { Button } from '~/components/ui/button';
import { formatDateTime } from '../jobs/lib/format';

export const Route = createFileRoute('/_signed-in/set-aside-events/')({
  component: SetAsideEventsPage,
});

/**
 * Upload events that failed every attempt and were set aside in the
 * dead-letter queue (add-processing-pipeline design D11), and the one action
 * that moves them all back for handling.
 */
function SetAsideEventsPage() {
  const queryClient = useQueryClient();
  const [moveStartedAt, setMoveStartedAt] = useState<number | null>(null);
  const listing = useQuery(setAsideEventsQueryOptions(moveStartedAt));
  // After the window, forget the start: the page then shows the latest move
  // as SQS reports it. A move SQS started too soon after an event arrived
  // can miss it (0 moved); the action is offered again instead of the page
  // saying "Moving" for good.
  useEffect(() => {
    if (moveStartedAt === null) return;
    const timer = setTimeout(
      () => setMoveStartedAt(null),
      moveStartedAt + MOVE_START_WINDOW_MS - Date.now(),
    );
    return () => clearTimeout(timer);
  }, [moveStartedAt]);
  const redrive = useMutation({
    mutationFn: redriveSetAsideEvents,
    onSuccess: async () => {
      setMoveStartedAt(Date.now());
      await queryClient.invalidateQueries({ queryKey: setAsideEventKeys.all });
    },
  });

  const data = listing.data;
  const nothingSetAside =
    data !== undefined && data.count === 0 && data.events.length === 0;

  return (
    <section className="flex flex-col gap-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          Set-aside upload events
        </h1>
        <p className="text-sm text-muted-foreground">
          Upload events that failed every attempt are set aside instead of being
          lost. Moving them back hands each one to ingestion again; an upload
          that already has a job gets no second one.
        </p>
      </div>

      {listing.isPending && (
        <p className="text-sm text-muted-foreground">Loading...</p>
      )}

      {listing.error && (
        <p role="alert" className="text-sm text-destructive">
          {listing.error.message}
        </p>
      )}

      {data && <MoveStatus data={data} moveStarted={moveStartedAt !== null} />}

      {nothingSetAside && (
        <p
          data-testid="set-aside-empty"
          className="rounded-xl p-6 text-center text-sm text-muted-foreground ring-1 ring-foreground/10"
        >
          No upload events are set aside.
        </p>
      )}

      {data && !nothingSetAside && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p data-testid="set-aside-count" className="text-sm">
              About {data.count} {data.count === 1 ? 'event' : 'events'} set
              aside
              {data.events.length < data.count &&
                ` (showing ${data.events.length})`}
              .
            </p>
            <Button
              data-testid="set-aside-redrive"
              onClick={() => redrive.mutate()}
              disabled={redrive.isPending || data.move?.status === 'running'}
            >
              {redrive.isPending ? 'Starting...' : 'Move back for handling'}
            </Button>
          </div>
          {redrive.error && (
            <p role="alert" className="text-sm text-destructive">
              {redrive.error.message}
            </p>
          )}
          {data.events.length > 0 && <EventTable events={data.events} />}
        </>
      )}
    </section>
  );
}

function MoveStatus({
  data,
  moveStarted,
}: {
  data: SetAsideEventsResponse;
  moveStarted: boolean;
}) {
  const { move } = data;
  if (move?.status === 'running' || (moveStarted && data.count > 0)) {
    return (
      <p
        data-testid="set-aside-move-status"
        className="text-sm text-sky-700 dark:text-sky-300"
      >
        Moving events back for handling
        {move?.status === 'running' ? ` (${move.movedCount} so far)` : ''}...
      </p>
    );
  }
  if (!move) return null;
  return (
    <p
      data-testid="set-aside-move-status"
      className={
        move.status === 'failed'
          ? 'text-sm text-destructive'
          : 'text-sm text-muted-foreground'
      }
    >
      Last move: {move.status}, {move.movedCount}{' '}
      {move.movedCount === 1 ? 'event' : 'events'} moved back.
    </p>
  );
}

function EventTable({ events }: { events: SetAsideEvent[] }) {
  return (
    <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
      <table data-testid="set-aside-table" className="w-full text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-4 py-2 font-medium">
              Upload
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              First received
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Receives
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Message
            </th>
          </tr>
        </thead>
        <tbody>
          {events.map((event) => (
            <tr
              key={event.messageId}
              data-testid={`set-aside-event-${event.messageId}`}
              className="border-t border-foreground/10"
            >
              <td className="px-4 py-3 font-mono text-xs">
                {event.uploadKey ?? (
                  <span className="text-muted-foreground">not readable</span>
                )}
              </td>
              <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                {formatDateTime(event.firstReceivedAt)}
              </td>
              <td className="px-4 py-3 text-muted-foreground">
                {event.receiveCount}
              </td>
              <td
                className="max-w-40 truncate px-4 py-3 font-mono text-xs text-muted-foreground"
                title={event.messageId}
              >
                {event.messageId}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
