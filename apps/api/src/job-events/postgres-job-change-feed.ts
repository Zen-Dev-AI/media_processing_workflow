import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { JobChangedEventSchema } from '@repo/contracts/job-events';
import type { NotificationListener } from '@repo/db';
import { type Observable, Subject } from 'rxjs';
import type { JobChangeFeed, JobFeedEvent } from './job-change-feed.js';

/** The channel the `notify_job_changed` trigger sends on (migration 0005). */
export const JOB_CHANGED_CHANNEL = 'job_changed';

export const JOB_NOTIFICATION_LISTENER = Symbol('JOB_NOTIFICATION_LISTENER');

/**
 * Listens on `job_changed` over one dedicated connection (design D3).
 * Every reconnect after the first listen emits `resync`, since notifications
 * sent while disconnected are lost (D5).
 */
@Injectable()
export class PostgresJobChangeFeed
  implements JobChangeFeed, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PostgresJobChangeFeed.name);
  private readonly events = new Subject<JobFeedEvent>();
  private listening = false;

  readonly events$: Observable<JobFeedEvent> = this.events.asObservable();

  constructor(
    @Inject(JOB_NOTIFICATION_LISTENER)
    private readonly listener: NotificationListener,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.listener.listen(
      JOB_CHANGED_CHANNEL,
      (payload) => this.onNotify(payload),
      () => this.onListen(),
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.events.complete();
    await this.listener.close();
  }

  private onNotify(payload: string): void {
    const parsed = JobChangedEventSchema.safeParse({ jobId: payload });
    if (!parsed.success) {
      this.logger.warn(
        `Ignored a ${JOB_CHANGED_CHANNEL} payload that is not a job id`,
      );
      return;
    }
    this.events.next({ type: 'job-changed', jobId: parsed.data.jobId });
  }

  private onListen(): void {
    if (!this.listening) {
      this.listening = true;
      this.logger.log(`Listening for job changes on ${JOB_CHANGED_CHANNEL}`);
      return;
    }
    this.logger.warn(
      'Job change listener reconnected; asking clients to resync',
    );
    this.events.next({ type: 'resync' });
  }
}
