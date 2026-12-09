import {
  JOB_CHANGED_EVENT,
  JobChangedEventSchema,
  RESYNC_EVENT,
} from '@repo/contracts/job-events';
import { session } from '~/auth/session';
import { apiUrl } from '~/lib/config';
import { signOutNow } from './client';
import { SseParser } from './sse';

// The job change stream, GET /job-events (add-live-job-updates design D9).
// Read with fetch so it can send the bearer token, shared by every page that
// subscribes, and reconnected with backoff whenever it drops.

/** What subscribers hear. */
export type JobStreamEvent =
  | { type: 'job-changed'; jobId: string }
  /** Changes may have been missed: refetch every job shown. */
  | { type: 'resync' };

/**
 * `open` while events arrive; `connecting` while (re)connecting; `closed`
 * between attempts and when nobody subscribes. Pages poll unless `open`.
 */
export type JobStreamState = 'connecting' | 'open' | 'closed';

/** Reconnect delays, before jitter; the last repeats. */
export const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

/** No bytes, not even a heartbeat (every 15 s), for this long: reconnect. */
export const SILENCE_TIMEOUT_MS = 45_000;

/** The delay before reconnect attempt `attempt` (0-based): 75-100% of the step. */
export function backoffDelay(attempt: number, random: () => number): number {
  const base = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
  return Math.round(base * (0.75 + 0.25 * random()));
}

export interface JobEventStreamDeps {
  url: string;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  getToken: () => string | null;
  /** Gets a new access token; `false` when the sign-in has ended. */
  refresh: () => Promise<boolean>;
  onSignedOut: () => void;
  random?: () => number;
}

type Listener = (event: JobStreamEvent) => void;

export class JobEventStream {
  private readonly listeners = new Set<Listener>();
  private readonly stateListeners = new Set<() => void>();
  private state: JobStreamState = 'closed';
  /** Bumped by stop(): a running loop from an earlier start sees it and ends. */
  private generation = 0;
  private controller: AbortController | null = null;
  private wake: (() => void) | null = null;

  constructor(private readonly deps: JobEventStreamDeps) {}

  /** Listens for events; the first subscriber opens the stream, the last closes it. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.start();
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (this.listeners.size === 0) this.stop();
    };
  }

  getState = (): JobStreamState => this.state;

  /** For `useSyncExternalStore`. */
  subscribeState = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  };

  private start(): void {
    void this.run(++this.generation);
  }

  private stop(): void {
    this.generation++;
    this.controller?.abort();
    this.wake?.();
    this.setState('closed');
  }

  private async run(generation: number): Promise<void> {
    const active = () => generation === this.generation;
    let attempt = 0;
    let opened = false;
    let justRefreshed = false;

    while (active()) {
      this.setState('connecting');
      const result = await this.connect(active, () => {
        attempt = 0;
        justRefreshed = false;
        if (opened) this.emit({ type: 'resync' }); // missed while down (D5)
        opened = true;
      });
      if (!active()) return;

      if (result === 'unauthorized' && !justRefreshed) {
        if (!(await this.deps.refresh())) {
          if (active()) {
            this.setState('closed');
            this.deps.onSignedOut();
          }
          return;
        }
        justRefreshed = true;
        continue; // reconnect at once with the new token
      }

      this.setState('closed');
      await this.sleep(
        backoffDelay(attempt++, this.deps.random ?? Math.random),
      );
    }
  }

  /** One connection, until it ends, fails or is aborted. */
  private async connect(
    active: () => boolean,
    onOpen: () => void,
  ): Promise<'ended' | 'unauthorized'> {
    const controller = new AbortController();
    this.controller = controller;
    let silence: ReturnType<typeof setTimeout> | undefined;
    const watch = () => {
      clearTimeout(silence);
      silence = setTimeout(() => controller.abort(), SILENCE_TIMEOUT_MS);
    };

    try {
      const token = this.deps.getToken();
      const res = await this.deps.fetch(this.deps.url, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
        signal: controller.signal,
        cache: 'no-store',
      });
      if (res.status === 401) return 'unauthorized';
      if (!res.ok || !res.body) return 'ended';

      watch();
      this.setState('open');
      onOpen();
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      const parser = new SseParser();
      for (;;) {
        const { value, done } = await reader.read();
        if (done || !active()) return 'ended';
        watch();
        for (const message of parser.push(value)) {
          this.handle(message.event, message.data);
        }
      }
    } catch {
      return 'ended'; // network error, or aborted (silence or stop)
    } finally {
      clearTimeout(silence);
      controller.abort();
    }
  }

  private handle(event: string, data: string): void {
    if (event === RESYNC_EVENT) {
      this.emit({ type: 'resync' });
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
      this.emit({ type: 'job-changed', jobId: parsed.data.jobId });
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

  /** Waits `ms`, or less if stop() wakes it. */
  private sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wake = done;
    }).finally(() => {
      this.wake = null;
    });
  }
}

/** The app's one stream, shared by the jobs page and job pages. */
export const jobEventStream = new JobEventStream({
  url: `${apiUrl}/job-events`,
  fetch: (url, init) => fetch(url, init),
  getToken: () => session.accessToken,
  refresh: () => session.refresh(),
  onSignedOut: signOutNow,
});
