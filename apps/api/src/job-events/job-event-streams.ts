import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  JOB_CHANGED_EVENT,
  type JobChangedEvent,
  RESYNC_EVENT,
} from '@repo/contracts/job-events';
import type { EnvConfig } from '../config/env.schema.js';
import {
  JOB_CHANGE_FEED,
  type JobChangeFeed,
  type JobFeedEvent,
} from './job-change-feed.js';

/** Where a stream's text goes: the HTTP response, in the controller. */
export interface StreamSink {
  write(chunk: string): void;
  end(): void;
}

/** How long the browser waits before reconnecting on its own (SSE `retry`). */
export const RETRY_MS = 1000;

export const HEARTBEAT = ': heartbeat\n\n';

/** One SSE event: `event:` and a JSON `data:` line, then a blank line. */
export function formatEvent(event: JobFeedEvent): string {
  if (event.type === 'resync') {
    return `event: ${RESYNC_EVENT}\ndata: {}\n\n`;
  }
  const data: JobChangedEvent = { jobId: event.jobId };
  return `event: ${JOB_CHANGED_EVENT}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * The open GET /job-events streams of this API instance (add-live-job-updates
 * design D4, D6, D7): each gets every feed event and a heartbeat comment,
 * and ends when its access token expires or the feed ends (shutdown).
 */
@Injectable()
export class JobEventStreams {
  private readonly maxStreams: number;
  private readonly heartbeatMs: number;
  private openCount = 0;

  constructor(
    @Inject(JOB_CHANGE_FEED) private readonly feed: JobChangeFeed,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.maxStreams = config.get('JOB_EVENTS_MAX_STREAMS', { infer: true });
    this.heartbeatMs = config.get('JOB_EVENTS_HEARTBEAT_MS', { infer: true });
  }

  /** Streams open right now. */
  get size(): number {
    return this.openCount;
  }

  /** Whether another stream may open (D6). */
  hasRoom(): boolean {
    return this.openCount < this.maxStreams;
  }

  /**
   * Starts a stream into `sink` until `expiresAt` (ms since the epoch).
   * Returns the function that closes it (on client disconnect); closing
   * twice is harmless. Call only after `hasRoom()`.
   */
  open(sink: StreamSink, expiresAt: number): () => void {
    this.openCount += 1;
    let closed = false;

    const close = () => {
      if (closed) return;
      closed = true;
      this.openCount -= 1;
      subscription.unsubscribe();
      clearInterval(heartbeat);
      clearTimeout(expiry);
    };
    const end = () => {
      if (closed) return;
      close();
      sink.end();
    };

    sink.write(`retry: ${RETRY_MS}\n\n`);
    const subscription = this.feed.events$.subscribe({
      next: (event) => sink.write(formatEvent(event)),
      complete: end,
    });
    const heartbeat = setInterval(
      () => sink.write(HEARTBEAT),
      this.heartbeatMs,
    );
    const expiry = setTimeout(end, Math.max(0, expiresAt - Date.now()));
    return close;
  }
}
