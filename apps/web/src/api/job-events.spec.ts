import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  backoffDelay,
  IDLE_CLOSE_MS,
  JobEventStream,
  type JobStreamEvent,
  SILENCE_TIMEOUT_MS,
} from './job-events';

const JOB_ID = '0b9f3c1e-5a8d-4c2b-9e7f-1a2b3c4d5e6f';
const encoder = new TextEncoder();

interface Connection {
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
  const open = vi.fn(async (signal: AbortSignal) => {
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
    signal.addEventListener('abort', () => {
      try {
        controller.error(new DOMException('Aborted', 'AbortError'));
      } catch {
        // already closed
      }
    });
    connections.push({
      send: (text) => controller.enqueue(encoder.encode(text)),
      end: () => controller.close(),
      aborted: () => signal.aborted,
    });
    return new Response(body, { status: 200 });
  });
  return { open, planned, connections };
}

function setup() {
  const server = fakeServer();
  const stream = new JobEventStream({
    open: server.open,
    random: () => 1, // no jitter: delays are exactly BACKOFF_MS
  });
  const events: JobStreamEvent[] = [];
  return { ...server, fetch: server.open, stream, events };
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

  it('opens and reports job-changed events', async () => {
    const { stream, connections, events } = setup();
    stream.subscribe((e) => events.push(e));
    await tick();

    expect(stream.getState()).toBe('open');

    connections[0]!.send(`retry: 1000\n\n: heartbeat\n\n`);
    events.length = 0; // the resync on open
    connections[0]!.send(
      `event: job-changed\ndata: {"jobId":"${JOB_ID}","parts":["job","steps"]}\n\n`,
    );
    connections[0]!.send(
      'event: job-changed\ndata: {"jobId":"nope","parts":["job"]}\n\n',
    );
    // The add-live-job-updates shape, without parts: ignored.
    connections[0]!.send(`event: job-changed\ndata: {"jobId":"${JOB_ID}"}\n\n`);
    connections[0]!.send('event: job-changed\ndata: not json\n\n');
    await tick();

    expect(events).toEqual([
      { type: 'job-changed', jobId: JOB_ID, parts: ['job', 'steps'] },
    ]);
  });

  it('passes on resync events from the API', async () => {
    const { stream, connections, events } = setup();
    stream.subscribe((e) => events.push(e));
    await tick();

    events.length = 0; // the resync on open
    connections[0]!.send('event: resync\ndata: {}\n\n');
    await tick();

    expect(events).toEqual([{ type: 'resync' }]);
  });

  it('shares one connection, and closes it soon after the last subscriber leaves', async () => {
    const { stream, fetch, connections } = setup();
    const first = stream.subscribe(() => {});
    const second = stream.subscribe(() => {});
    await tick();
    expect(fetch).toHaveBeenCalledTimes(1);

    first();
    await tick(IDLE_CLOSE_MS);
    expect(connections[0]!.aborted()).toBe(false);

    second();
    await tick(IDLE_CLOSE_MS - 1);
    expect(connections[0]!.aborted()).toBe(false);
    await tick(1);
    expect(connections[0]!.aborted()).toBe(true);
    expect(stream.getState()).toBe('closed');
    await tick(60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the connection when a page leaves and the next one subscribes at once', async () => {
    const { stream, fetch, connections } = setup();
    const leaving = stream.subscribe(() => {});
    await tick();

    leaving();
    const arriving = stream.subscribe(() => {});
    await tick(IDLE_CLOSE_MS * 2);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(connections[0]!.aborted()).toBe(false);
    expect(stream.getState()).toBe('open');
    arriving();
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

  it('asks subscribers to resync on every open, the first included', async () => {
    const { stream, connections, events } = setup();
    stream.subscribe((e) => events.push(e));
    await tick();
    expect(events).toEqual([{ type: 'resync' }]);

    connections[0]!.end();
    await tick(1_000);

    expect(stream.getState()).toBe('open');
    expect(events).toEqual([{ type: 'resync' }, { type: 'resync' }]);
  });

  it('backs off when the API still answers 401 (the client has signed out)', async () => {
    const { stream, fetch, planned } = setup();
    planned.push(401);
    stream.subscribe(() => {});
    await tick();

    expect(stream.getState()).toBe('closed');
    await tick(1_000);
    expect(fetch).toHaveBeenCalledTimes(2);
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
    await tick(IDLE_CLOSE_MS);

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
