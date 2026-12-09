import { type Observable, Subject } from 'rxjs';
import type { JobChangeFeed, JobFeedEvent } from './job-change-feed.js';

/** Test double: `emit()` pushes events to every subscriber. */
export class FakeJobChangeFeed implements JobChangeFeed {
  private readonly events = new Subject<JobFeedEvent>();
  readonly events$: Observable<JobFeedEvent> = this.events.asObservable();

  emit(event: JobFeedEvent): void {
    this.events.next(event);
  }

  /** Whether any stream is subscribed. */
  get observed(): boolean {
    return this.events.observed;
  }
}
