import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  backoffDelay,
  JobEventStream,
  type JobStreamEvent,
  SILENCE_TIMEOUT_MS,
} from './job-events';

const JOB_ID = '0b9f3c1e-5a8d-4c2b-9e7f-1a2b3c4d5e6f';
const encoder = new TextEncoder();

interface Connection {
  authorization: string | undefined;
  send: (text: string) => void;
  end: () => void;
  aborted: () => boolean;
}

/**
 * A fake API. Each fetch takes the next planned answer: a status code, a
 * network error, or (when none is planned) an open stream the test drives.
 */
function fakeServer() {
  const planned: (number | 'network-error')[] = [];
  const connections: Connection[] = [];
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const authorization = (init.headers as Record<string, string>)
      .authorization;
    const answer = planned.shift();
    if (answer === 'network-error') throw new TypeError('Failed to fetch');
    if (typeof answer === 'number') {
      return new Response(null, { status: answer });
    }
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
    });
    init.signal?.addEventListener('abort', () => {
      try {
        controller.error(new DOMException('Aborted', 'AbortError'));
      } catch {
        // already closed
      }
    });
    connections.push({
      authorization,
      send: (text) => controller.enqueue(encoder.encode(text)),
      end: () => controller.close(),
      aborted: () => init.signal?.aborted ?? false,
    });
    return new Response(body, { status: 200 });
  });
  return { fetch, planned, connections };
}

function setup({ refreshSucceeds = true } = {}) {
  const server = fakeServer();
  let token = 'token-1';
  const refresh = vi.fn(async () => {
    if (!refreshSucceeds) return false;
    token = 'token-2';
    return true;
  });
  const onSignedOut = vi.fn();
  const stream = new JobEventStream({
    url: 'http://api.test/job-events',
    fetch: server.fetch,
    getToken: () => token,
    refresh,
    onSignedOut,
    random: () => 1, // no jitter: delays are exactly BACKOFF_MS
  });
  const events: JobStreamEvent[] = [];
  return { ...server, stream, refresh, onSignedOut, events };
}

/** Lets pending promises and due timers run. */
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

describe('JobEventStream', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens with the bearer token and reports job-changed events', async () => {
    const { stream, connections, events } = setup();
    stream.subscribe((e) => events.push(e));
    await tick();

    expect(stream.getState()).toBe('open');
    expect(connections[0]!.authorization).toBe('Bearer token-1');

    connections[0]!.send(`retry: 1000\n\n: heartbeat\n\n`);
    connections[0]!.send(`event: job-changed\ndata: {"jobId":"${JOB_ID}"}\n\n`);
    connections[0]!.send('event: job-changed\ndata: {"jobId":"nope"}\n\n');
    connections[0]!.send('event: job-changed\ndata: not json\n\n');
    await tick();

    expect(events).toEqual([{ type: 'job-changed', jobId: JOB_ID }]);
  });

  it('passes on resync events from the API', async () => {
    const { stream, connections, events } = setup();
    stream.subscribe((e) => events.push(e));
    await tick();

    connections[0]!.send('event: resync\ndata: {}\n\n');
    await tick();

    expect(events).toEqual([{ type: 'resync' }]);
  });

  it('shares one connection, and closes it when the last subscriber leaves', async () => {
    const { stream, fetch, connections } = setup();
    const first = stream.subscribe(() => {});
    const second = stream.subscribe(() => {});
    await tick();
    expect(fetch).toHaveBeenCalledTimes(1);

    first();
    await tick();
    expect(connections[0]!.aborted()).toBe(false);

    second();
    await tick();
    expect(connections[0]!.aborted()).toBe(true);
    expect(stream.getState()).toBe('closed');
    await tick(60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reconnects after 1, 2 and 4 s while the API fails, then resets the delay once open', async () => {
    const { stream, fetch, planned, connections } = setup();
    planned.push(503, 'network-error', 500);
    stream.subscribe(() => {});
    await tick();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(stream.getState()).toBe('closed');

    await tick(999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    await tick(2_000);
    expect(fetch).toHaveBeenCalledTimes(3);
    await tick(4_000);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(stream.getState()).toBe('open');

    connections[0]!.end();
    await tick(999);
    expect(fetch).toHaveBeenCalledTimes(4);
    await tick(1);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('never waits more than 30 s between attempts', async () => {
    const { stream, fetch, planned } = setup();
    planned.push(...Array<number>(10).fill(503));
    stream.subscribe(() => {});
    await tick();
    // 1 + 2 + 4 + 8 + 16 + 30 + 30 s
    await tick(91_000);
    expect(fetch).toHaveBeenCalledTimes(8);
  });

  it('asks subscribers to resync after a reconnect, not on the first open', async () => {
    const { stream, connections, events } = setup();
    stream.subscribe((e) => events.push(e));
    await tick();
    expect(events).toEqual([]);

    connections[0]!.end();
    await tick(1_000);

    expect(stream.getState()).toBe('open');
    expect(events).toEqual([{ type: 'resync' }]);
  });

  it('refreshes the token on 401 and reconnects at once with the new one', async () => {
    const { stream, planned, connections, refresh } = setup();
    planned.push(401);
    stream.subscribe(() => {});
    await tick();

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(stream.getState()).toBe('open');
    expect(connections[0]!.authorization).toBe('Bearer token-2');
  });

  it('backs off instead of refreshing again when the new token also gets 401', async () => {
    const { stream, fetch, planned, refresh } = setup();
    planned.push(401, 401);
    stream.subscribe(() => {});
    await tick();

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(stream.getState()).toBe('closed');
    await tick(1_000);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('signs out and stops when the refresh fails', async () => {
    const { stream, fetch, planned, onSignedOut } = setup({
      refreshSucceeds: false,
    });
    planned.push(401);
    stream.subscribe(() => {});
    await tick();

    expect(onSignedOut).toHaveBeenCalledTimes(1);
    expect(stream.getState()).toBe('closed');
    await tick(60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reconnects when nothing, not even a heartbeat, arrives for 45 s', async () => {
    const { stream, fetch, connections } = setup();
    stream.subscribe(() => {});
    await tick();

    await tick(SILENCE_TIMEOUT_MS - 1_000);
    connections[0]!.send(': heartbeat\n\n');
    await tick(SILENCE_TIMEOUT_MS - 1_000);
    expect(connections[0]!.aborted()).toBe(false);

    await tick(1_000);
    expect(connections[0]!.aborted()).toBe(true);
    await tick(1_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(stream.getState()).toBe('open');
  });

  it('notifies state listeners on each change', async () => {
    const { stream, planned } = setup();
    planned.push(503);
    const states: string[] = [];
    stream.subscribeState(() => states.push(stream.getState()));
    const unsubscribe = stream.subscribe(() => {});
    await tick(1_000);
    unsubscribe();

    expect(states).toEqual([
      'connecting',
      'closed',
      'connecting',
      'open',
      'closed',
    ]);
  });
});

describe('backoffDelay', () => {
  it('waits 75 to 100% of each step, then 30 s at most', () => {
    expect(backoffDelay(0, () => 0)).toBe(750);
    expect(backoffDelay(0, () => 1)).toBe(1_000);
    expect(backoffDelay(3, () => 1)).toBe(8_000);
    expect(backoffDelay(5, () => 1)).toBe(30_000);
    expect(backoffDelay(50, () => 1)).toBe(30_000);
  });
});
