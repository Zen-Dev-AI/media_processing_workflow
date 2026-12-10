import type { ConfigService } from '@nestjs/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import { FakeJobChangeFeed } from './fake-job-change-feed.factory.js';
import {
  HEARTBEAT,
  JOB_EVENTS_BATCH_MS,
  JobEventStreams,
  type StreamSink,
} from './job-event-streams.js';

const JOB_ID = '0b9f3c1e-5a8d-4c2b-9e7f-1a2b3c4d5e6f';
const OTHER_JOB_ID = '1c8e2d3f-6b9a-4d1c-8f7e-2b3c4d5e6f7a';
const RESYNC = 'event: resync\ndata: {}\n\n';

/** The SSE text of one `job-changed` event. */
const changed = (jobId: string, parts: string[]) =>
  `event: job-changed\ndata: ${JSON.stringify({ jobId, parts })}\n\n`;
const HEARTBEAT_MS = 15_000;
const FIFTEEN_MINUTES = 15 * 60_000;

function config(maxStreams = 2): ConfigService<EnvConfig, true> {
  const values = {
    JOB_EVENTS_MAX_STREAMS: maxStreams,
    JOB_EVENTS_HEARTBEAT_MS: HEARTBEAT_MS,
  };
  return {
    get: (key: keyof typeof values) => values[key],
  } as unknown as ConfigService<EnvConfig, true>;
}

function recordingSink() {
  const chunks: string[] = [];
  let ended = false;
  const sink: StreamSink = {
    write: (chunk) => chunks.push(chunk),
    end: () => {
      ended = true;
    },
  };
  return { sink, chunks, ended: () => ended };
}

describe('JobEventStreams', () => {
  let feed: FakeJobChangeFeed;

  beforeEach(() => {
    vi.useFakeTimers();
    feed = new FakeJobChangeFeed();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts with a retry line, then writes a window of changes as SSE', () => {
    const streams = new JobEventStreams(feed, config());
    const { sink, chunks } = recordingSink();
    streams.open(sink, Date.now() + FIFTEEN_MINUTES);

    feed.emit({ type: 'job-changed', jobId: JOB_ID, parts: ['steps'] });
    vi.advanceTimersByTime(JOB_EVENTS_BATCH_MS - 1);
    expect(chunks).toEqual(['retry: 1000\n\n']);
    vi.advanceTimersByTime(1);

    expect(chunks).toEqual(['retry: 1000\n\n', changed(JOB_ID, ['steps'])]);
  });

  it('writes a burst once, each job named once with its parts combined', () => {
    const streams = new JobEventStreams(feed, config());
    const { sink, chunks } = recordingSink();
    streams.open(sink, Date.now() + FIFTEEN_MINUTES);

    for (let i = 0; i < 5; i++) {
      feed.emit({ type: 'job-changed', jobId: JOB_ID, parts: ['steps'] });
    }
    feed.emit({ type: 'job-changed', jobId: OTHER_JOB_ID, parts: ['job'] });
    feed.emit({ type: 'job-changed', jobId: JOB_ID, parts: ['job'] });
    vi.advanceTimersByTime(JOB_EVENTS_BATCH_MS);

    expect(chunks.slice(1)).toEqual([
      changed(JOB_ID, ['job', 'steps']) + changed(OTHER_JOB_ID, ['job']),
    ]);
  });

  it('keeps writing every window while changes keep coming', () => {
    const streams = new JobEventStreams(feed, config());
    const { sink, chunks } = recordingSink();
    streams.open(sink, Date.now() + FIFTEEN_MINUTES);

    for (let ms = 0; ms < 4 * JOB_EVENTS_BATCH_MS; ms += 50) {
      feed.emit({ type: 'job-changed', jobId: JOB_ID, parts: ['steps'] });
      vi.advanceTimersByTime(50);
    }

    expect(chunks.slice(1)).toEqual(
      Array<string>(4).fill(changed(JOB_ID, ['steps'])),
    );
  });

  it('sends resync at once and drops the pending window', () => {
    const streams = new JobEventStreams(feed, config());
    const { sink, chunks } = recordingSink();
    streams.open(sink, Date.now() + FIFTEEN_MINUTES);

    feed.emit({ type: 'job-changed', jobId: JOB_ID, parts: ['job'] });
    feed.emit({ type: 'resync' });
    expect(chunks.slice(1)).toEqual([RESYNC]);

    vi.advanceTimersByTime(JOB_EVENTS_BATCH_MS);
    expect(chunks.slice(1)).toEqual([RESYNC]);
  });

  it('gives every stream the same single write per window', () => {
    const streams = new JobEventStreams(feed, config());
    const first = recordingSink();
    const second = recordingSink();
    streams.open(first.sink, Date.now() + FIFTEEN_MINUTES);
    streams.open(second.sink, Date.now() + FIFTEEN_MINUTES);

    feed.emit({ type: 'job-changed', jobId: JOB_ID, parts: ['steps'] });
    feed.emit({ type: 'job-changed', jobId: JOB_ID, parts: ['steps'] });
    vi.advanceTimersByTime(JOB_EVENTS_BATCH_MS);

    expect(first.chunks.slice(1)).toEqual([changed(JOB_ID, ['steps'])]);
    expect(second.chunks).toEqual(first.chunks);
  });

  it('sends a heartbeat comment on every interval', () => {
    const streams = new JobEventStreams(feed, config());
    const { sink, chunks } = recordingSink();
    streams.open(sink, Date.now() + FIFTEEN_MINUTES);

    vi.advanceTimersByTime(2 * HEARTBEAT_MS);

    expect(chunks.filter((c) => c === HEARTBEAT)).toHaveLength(2);
  });

  it('ends the stream when the token expires, and stops writing', () => {
    const streams = new JobEventStreams(feed, config());
    const { sink, chunks, ended } = recordingSink();
    streams.open(sink, Date.now() + 20_000);

    vi.advanceTimersByTime(19_999);
    expect(ended()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(ended()).toBe(true);

    const written = chunks.length;
    feed.emit({ type: 'job-changed', jobId: JOB_ID, parts: ['job'] });
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(chunks).toHaveLength(written);
    expect(streams.size).toBe(0);
  });

  it('ends at once for a token that has already expired', () => {
    const streams = new JobEventStreams(feed, config());
    const { sink, ended } = recordingSink();
    streams.open(sink, Date.now() - 1);

    vi.advanceTimersByTime(0);

    expect(ended()).toBe(true);
  });

  it('stays open for a token that expires after the longest timer (~24.8 days)', () => {
    const streams = new JobEventStreams(feed, config());
    const { sink, ended } = recordingSink();
    const day = 24 * 60 * 60 * 1000;
    streams.open(sink, Date.now() + 30 * day);

    vi.advanceTimersByTime(day);
    expect(ended()).toBe(false);
    vi.advanceTimersByTime(2 ** 31 - 1 - day);
    expect(ended()).toBe(true);
  });

  it('has room up to the limit, and again once a stream closes', () => {
    const streams = new JobEventStreams(feed, config(2));
    const first = streams.open(
      recordingSink().sink,
      Date.now() + FIFTEEN_MINUTES,
    );
    streams.open(recordingSink().sink, Date.now() + FIFTEEN_MINUTES);

    expect(streams.hasRoom()).toBe(false);
    first();
    expect(streams.hasRoom()).toBe(true);
    expect(streams.size).toBe(1);
  });

  it('unsubscribes and clears its timers on close; closing twice is harmless', () => {
    const streams = new JobEventStreams(feed, config());
    const { sink, chunks, ended } = recordingSink();
    const close = streams.open(sink, Date.now() + FIFTEEN_MINUTES);

    close();
    close();

    expect(feed.observed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(streams.size).toBe(0);
    feed.emit({ type: 'job-changed', jobId: JOB_ID, parts: ['job'] });
    vi.advanceTimersByTime(JOB_EVENTS_BATCH_MS);
    expect(chunks).toEqual(['retry: 1000\n\n']);
    expect(ended()).toBe(false);
  });

  it('ends every stream when the feed ends (shutdown), dropping a pending window', () => {
    const streams = new JobEventStreams(feed, config());
    const { sink, chunks, ended } = recordingSink();
    streams.open(sink, Date.now() + FIFTEEN_MINUTES);

    feed.emit({ type: 'job-changed', jobId: JOB_ID, parts: ['job'] });
    feed.complete();

    expect(ended()).toBe(true);
    expect(streams.size).toBe(0);
    expect(chunks).toEqual(['retry: 1000\n\n']);
    expect(vi.getTimerCount()).toBe(0);
  });
});
