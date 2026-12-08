import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, type Database, eq, inArray, jobs, sql } from '@repo/db';
import type { MediaMetadata } from '@repo/contracts/uploads';
import { DRIZZLE_DB } from '../db/database.module.js';
import type { JobStatusActivitiesApi } from './activities.js';
import { toSafeErrorMessage } from './error-message.js';

/**
 * Status writes for a job (design D3/D4). Temporal may run an activity more
 * than once, so every update is guarded by the job's current status: a repeat
 * or late write matches no row and changes nothing. Timestamps come from the
 * database clock, never from workflow code.
 */
@Injectable()
export class JobStatusActivities implements JobStatusActivitiesApi {
  private readonly logger = new Logger(JobStatusActivities.name);

  constructor(@Inject(DRIZZLE_DB) private readonly db: Database) {}

  async markRunning(jobId: string): Promise<void> {
    const updated = await this.db
      .update(jobs)
      .set({ status: 'running', startedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(eq(jobs.id, jobId), eq(jobs.status, 'queued')))
      .returning({ id: jobs.id });
    this.logOutcome('running', jobId, updated.length);
  }

  async markSucceeded(jobId: string, metadata: MediaMetadata): Promise<void> {
    const updated = await this.db
      .update(jobs)
      .set({
        status: 'succeeded',
        mediaMetadata: metadata,
        completedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(jobs.id, jobId), eq(jobs.status, 'running')))
      .returning({ id: jobs.id });
    this.logOutcome('succeeded', jobId, updated.length);
  }

  async markFailed(jobId: string, errorMessage: string): Promise<void> {
    const updated = await this.db
      .update(jobs)
      .set({
        status: 'failed',
        errorMessage: toSafeErrorMessage(errorMessage),
        completedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(
        and(eq(jobs.id, jobId), inArray(jobs.status, ['queued', 'running'])),
      )
      .returning({ id: jobs.id });
    this.logOutcome('failed', jobId, updated.length);
  }

  private logOutcome(status: string, jobId: string, rows: number): void {
    if (rows > 0) {
      this.logger.log(`Job ${jobId} -> ${status}`);
    } else {
      // Expected on activity retries and late writes; not an error.
      this.logger.log(`Job ${jobId} -> ${status}: no-op (guard did not match)`);
    }
  }
}
