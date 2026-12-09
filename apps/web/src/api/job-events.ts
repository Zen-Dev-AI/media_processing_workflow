import {
  JOB_CHANGED_EVENT,
  JobChangedEventSchema,
  type JobEvent,
  RESYNC_EVENT,
} from '@repo/contracts/job-events';
import { api } from './client';
import { SseParser } from './sse';

// The job change stream, GET /job-events (add-live-job-updates design D9).
// Opened through the shared ky client, so it gets the bearer token and the
// refresh-on-401 (and sign-out) handling every other API call has; read as
// a stream, shared by every page that subscribes, and reconnected with
// backoff whenever it drops.

/** What subscribers hear: a changed job, or `resync` (refetch every job shown). */
export type JobStreamEvent = JobEvent;

/**
 * `open` while events arrive; `connecting` while (re)connecting; `closed`
 * between attempts and when nobody subscribes. Pages poll unless `open`.
 */
export type JobStreamState = 'connecting' | 'open' | 'closed';

/** Reconnect delays, before jitter; the last repeats. */
export const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

/** No bytes, not even a heartbeat (every 15 s), for this long: reconnect. */
export const SILENCE_TIMEOUT_MS = 45_000;

/**
 * How long the stream stays open after its last subscriber leaves. Moving
 * from the jobs page to a job page unmounts one before mounting the other;
 * the wait keeps one connection across that.
 */
export const IDLE_CLOSE_MS = 1_000;

/** The delay before reconnect attempt `attempt` (0-based): 75-100% of the step. */
export function backoffDelay(attempt: number, random: () => number): number {
  const base = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
  return Math.round(base * (0.75 + 0.25 * random()));
}

/** Waits `ms`, or less if `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export interface JobEventStreamDeps {
  /**
   * Requests GET /job-events. Authentication is the caller's: the app's
   * ky client refreshes on 401 and signs out when that fails.
   */
  open: (signal: AbortSignal) => Promise<Response>;
  random?: () => number;
}

type Listener = (event: JobStreamEvent) => void;

export class JobEventStream {
  private readonly listeners = new Set<Listener>();
  private readonly stateListeners = new Set<() => void>();
  private state: JobStreamState = 'closed';
  /** Aborted by stop(): ends the current run, its connection and its waits. */
  private run: AbortController | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: JobEventStreamDeps) {}

  /**
   * Listens for events. The first subscriber opens the stream; it closes
   * IDLE_CLOSE_MS after the last one leaves, unless another subscribes.
   */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    clearTimeout(this.idleTimer);
    if (!this.run) this.start();
    return () => {
      if (!this.listeners.delete(listener) || this.listeners.size > 0) return;
      this.idleTimer = setTimeout(() => this.stop(), IDLE_CLOSE_MS);
    };
  }

  getState = (): JobStreamState => this.state;

  /** For `useSyncExternalStore`. */
  subscribeState = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  };

  private start(): void {
    this.run = new AbortController();
    void this.loop(this.run.signal);
  }

  private stop(): void {
    this.run?.abort();
    this.run = null;
    this.setState('closed');
  }

  private async loop(signal: AbortSignal): Promise<void> {
    let attempt = 0;
    while (!signal.aborted) {
      this.setState('connecting');
      await this.connect(signal, () => {
        attempt = 0;
        // Changes before this point were not sent to us: while disconnected,
        // and on the first open, after the page's first fetch began (D5).
        this.emit({ type: RESYNC_EVENT });
      });
      if (signal.aborted) return;
      this.setState('closed');
      await pause(
        backoffDelay(attempt++, this.deps.random ?? Math.random),
        signal,
      );
    }
  }

  /** One connection, until it ends, fails, goes silent or the run stops. */
  private async connect(
    signal: AbortSignal,
    onOpen: () => void,
  ): Promise<void> {
    const silence = new AbortController();
    let silenceTimer: ReturnType<typeof setTimeout> | undefined;
    const watch = () => {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => silence.abort(), SILENCE_TIMEOUT_MS);
    };

    try {
      const res = await this.deps.open(
        AbortSignal.any([signal, silence.signal]),
      );
      // A 401 here means the refresh failed and ky has signed the user out;
      // the page unmounts and stops the stream. Anything else: back off.
      if (!res.ok || !res.body) return;

      watch();
      this.setState('open');
      onOpen();
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      const parser = new SseParser();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        watch();
        for (const message of parser.push(value)) {
          this.handle(message.event, message.data);
        }
      }
    } catch {
      // network error, or aborted (silence or stop)
    } finally {
      clearTimeout(silenceTimer);
      silence.abort();
    }
  }

  private handle(event: string, data: string): void {
    if (event === RESYNC_EVENT) {
      this.emit({ type: RESYNC_EVENT });
      return;
    }
    if (event !== JOB_CHANGED_EVENT) return;
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      return;
    }
    const parsed = JobChangedEventSchema.safeParse(json);
    if (parsed.success) {
      this.emit({ type: JOB_CHANGED_EVENT, jobId: parsed.data.jobId });
    }
  }

  private emit(event: JobStreamEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private setState(state: JobStreamState): void {
    if (state === this.state) return;
    this.state = state;
    for (const listener of this.stateListeners) listener();
  }
}

/** The app's one stream, shared by the jobs page and job pages. */
export const jobEventStream = new JobEventStream({
  open: (signal) =>
    api.get('job-events', {
      signal,
      timeout: false,
      throwHttpErrors: false,
      cache: 'no-store',
    }),
});
