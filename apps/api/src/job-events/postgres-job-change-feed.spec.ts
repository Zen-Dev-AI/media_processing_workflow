import type { NotificationListener } from '@repo/db';
import { describe, expect, it, vi } from 'vitest';
import type { JobFeedEvent } from './job-change-feed.js';
import {
  JOB_CHANGED_CHANNEL,
  LISTEN_RETRY_MS,
  PostgresJobChangeFeed,
} from './postgres-job-change-feed.js';

const JOB_ID = '0b9f3c1e-5a8d-4c2b-9e7f-1a2b3c4d5e6f';

/** A listener whose callbacks the test calls, as postgres.js would. */
function stubListener() {
  let onNotify: (payload: string) => void = () => {};
  let onListen: () => void = () => {};
  const listen = vi.fn<NotificationListener['listen']>(
    async (_channel, notify, onListenCallback) => {
      onNotify = notify;
      onListen = onListenCallback;
      onListenCallback();
    },
  );
  const close = vi.fn<NotificationListener['close']>(async () => {});
  const listener: NotificationListener = { listen, close };
  return {
    listener,
    listen,
    close,
    notify: (payload: string) => onNotify(payload),
    reconnect: () => onListen(),
  };
}

async function startedFeed() {
  const stub = stubListener();
  const feed = new PostgresJobChangeFeed(stub.listener);
  const events: JobFeedEvent[] = [];
  feed.events$.subscribe((event) => events.push(event));
  feed.onModuleInit();
  return { ...stub, feed, events };
}

describe('PostgresJobChangeFeed', () => {
  it('listens on the job_changed channel', async () => {
    const { listen } = await startedFeed();

    expect(listen).toHaveBeenCalledWith(
      JOB_CHANGED_CHANNEL,
      expect.any(Function),
      expect.any(Function),
    );
  });

  it('reports a notified job id as job-changed, and nothing on the first listen', async () => {
    const { notify, events } = await startedFeed();

    notify(JOB_ID);

    expect(events).toEqual([{ type: 'job-changed', jobId: JOB_ID }]);
  });

  it('ignores a payload that is not a job id', async () => {
    const { notify, events } = await startedFeed();

    notify('not-a-uuid');

    expect(events).toEqual([]);
  });

  it('emits resync on every listen after the first (a reconnect)', async () => {
    const { reconnect, events } = await startedFeed();

    reconnect();
    reconnect();

    expect(events).toEqual([{ type: 'resync' }, { type: 'resync' }]);
  });

  it('does not hold up startup, retries a failed first listen, then asks clients to resync', async () => {
    vi.useFakeTimers();
    try {
      const stub = stubListener();
      stub.listen.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const feed = new PostgresJobChangeFeed(stub.listener);
      const events: JobFeedEvent[] = [];
      feed.events$.subscribe((event) => events.push(event));

      feed.onModuleInit();
      await vi.advanceTimersByTimeAsync(0);
      expect(stub.listen).toHaveBeenCalledTimes(1);
      expect(events).toEqual([]);

      await vi.advanceTimersByTimeAsync(LISTEN_RETRY_MS);
      expect(stub.listen).toHaveBeenCalledTimes(2);
      expect(events).toEqual([{ type: 'resync' }]);
      await feed.onModuleDestroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('completes the events and closes the connection on shutdown', async () => {
    const { feed, close } = await startedFeed();
    let completed = false;
    feed.events$.subscribe({ complete: () => (completed = true) });

    await feed.onModuleDestroy();

    expect(completed).toBe(true);
    expect(close).toHaveBeenCalled();
  });
});
