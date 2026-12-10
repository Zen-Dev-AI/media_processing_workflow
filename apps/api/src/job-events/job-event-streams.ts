import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  JOB_CHANGE_PARTS,
  JOB_CHANGED_EVENT,
  type JobChangePart,
  type JobChangedEvent,
  RESYNC_EVENT,
} from '@repo/contracts/job-events';
import type { EnvConfig } from '../config/env.schema.js';
import {
  JOB_CHANGE_FEED,
  type JobChangeFeed,
  type JobFeedEvent,
} from './job-change-feed.js';
import { Observable, type OperatorFunction, share } from 'rxjs';

/** Where a stream's text goes: the HTTP response, in the controller. */
export interface StreamSink {
  write(chunk: string): void;
  end(): void;
}

/** How long the browser waits before reconnecting on its own (SSE `retry`). */
const RETRY_MS = 1000;

/** The longest delay setTimeout supports. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export const HEARTBEAT = ': heartbeat\n\n';

/**
 * How long changes are collected before streams hear about them
 * (improve-live-update-efficiency D2).
 */
export const JOB_EVENTS_BATCH_MS = 250;

const RESYNC_CHUNK = `event: ${RESYNC_EVENT}\ndata: {}\n\n`;

/** One `job-changed` SSE event: `event:` and a JSON `data:` line, then a blank line. */
function formatJobChanged(jobId: string, parts: Set<JobChangePart>): string {
  const data: JobChangedEvent = {
    jobId,
    parts: JOB_CHANGE_PARTS.filter((part) => parts.has(part)),
  };
  return `event: ${JOB_CHANGED_EVENT}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Turns feed events into the text streams write (D2): the first change
 * opens a window; when it closes, every changed job is written once, its
 * parts combined, all in one string. A fixed window (not restarted by each
 * change) keeps steady progress writes flowing out every `windowMs`.
 * `resync` drops the window (clients refetch everything anyway) and goes
 * out at once; when the feed ends, a pending window is dropped.
 */
export function batchJobEvents(
  windowMs = JOB_EVENTS_BATCH_MS,
): OperatorFunction<JobFeedEvent, string> {
  return (source) =>
    new Observable<string>((subscriber) => {
      let pending = new Map<string, Set<JobChangePart>>();
      let timer: ReturnType<typeof setTimeout> | undefined;

      const drop = () => {
        clearTimeout(timer);
        timer = undefined;
        pending = new Map();
      };
      const flush = () => {
        const chunk = [...pending]
          .map(([jobId, parts]) => formatJobChanged(jobId, parts))
          .join('');
        drop();
        subscriber.next(chunk);
      };

      const subscription = source.subscribe({
        next: (event) => {
          if (event.type === RESYNC_EVENT) {
            drop();
            subscriber.next(RESYNC_CHUNK);
            return;
          }
          const parts = pending.get(event.jobId) ?? new Set<JobChangePart>();
          for (const part of event.parts) parts.add(part);
          pending.set(event.jobId, parts);
          timer ??= setTimeout(flush, windowMs);
        },
        error: (err: unknown) => {
          drop();
          subscriber.error(err);
        },
        complete: () => {
          drop();
          subscriber.complete();
        },
      });
      return () => {
        drop();
        subscription.unsubscribe();
      };
    });
}

/**
 * The open GET /job-events streams of this API instance (add-live-job-updates
 * design D4, D6, D7): each gets every batch of feed events
 * (improve-live-update-efficiency D2) and a heartbeat comment, and ends when
 * its access token expires or the feed ends (shutdown).
 */
@Injectable()
export class JobEventStreams {
  private readonly maxStreams: number;
  private readonly heartbeatMs: number;
  private openCount = 0;
  /** Feed events batched and formatted once, shared by every open stream. */
  private readonly formatted$: Observable<string>;

  constructor(
    @Inject(JOB_CHANGE_FEED) feed: JobChangeFeed,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.maxStreams = config.get('JOB_EVENTS_MAX_STREAMS', { infer: true });
    this.heartbeatMs = config.get('JOB_EVENTS_HEARTBEAT_MS', { infer: true });
    this.formatted$ = feed.events$.pipe(batchJobEvents(), share());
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
   * twice is harmless. Throws when there is no room: check `hasRoom()`
   * first, before writing any response headers.
   */
  open(sink: StreamSink, expiresAt: number): () => void {
    if (!this.hasRoom()) {
      throw new Error('JobEventStreams.open: the stream limit is reached');
    }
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
    const subscription = this.formatted$.subscribe({
      next: (chunk) => sink.write(chunk),
      complete: end,
    });
    const heartbeat = setInterval(
      () => sink.write(HEARTBEAT),
      this.heartbeatMs,
    );
    // setTimeout fires at once past 2^31-1 ms (~24.8 days): end the stream
    // then instead, and the client reconnects with a current token.
    const expiry = setTimeout(
      end,
      Math.min(MAX_TIMEOUT_MS, Math.max(0, expiresAt - Date.now())),
    );
    return close;
  }
}
