import { Inject, Injectable } from '@nestjs/common';
import type { StepName } from '@repo/contracts/steps';
import {
  and,
  type Database,
  eq,
  jobSteps,
  type PgUpdateSetSource,
  sql,
} from '@repo/db';
import { toSafeErrorMessage } from '../activities/error-message.js';
import { DRIZZLE_DB } from '../db/database.module.js';
import { openStepsOfOpenJob } from './step-writes.js';

export interface StepRunOptions {
  /** Temporal's attempt number for this run of the activity (1-based). */
  attempt: number;
  /** Transcode steps: progress starts at 0 and ends at 100. */
  reportsProgress?: boolean;
}

/**
 * Records one attempt of a step activity (add-processing-pipeline design D3).
 * Only the activity sees each attempt, so it records the attempt number and
 * each attempt's error; the workflow records the final failure, because only
 * it knows that no attempt follows. Every write is guarded: a step that is
 * final, or whose job is final, never changes.
 */
@Injectable()
export class StepRecorder {
  constructor(@Inject(DRIZZLE_DB) private readonly db: Database) {}

  async run<T>(
    jobId: string,
    step: StepName,
    options: StepRunOptions,
    work: () => Promise<T>,
  ): Promise<T> {
    const result = await this.start(jobId, step, options, work);
    await this.succeed(jobId, step, options);
    return result;
  }

  /**
   * The first part of a step that goes on after this activity, such as
   * starting a job in a managed service (add-captions D2). The step stays
   * `running` until `finish`, or until the workflow records its failure.
   */
  async start<T>(
    jobId: string,
    step: StepName,
    options: StepRunOptions,
    work: () => Promise<T>,
  ): Promise<T> {
    // The first attempt's start time is kept, and so is a previous attempt's
    // error, until the step succeeds (spec "Step retried after an error").
    await this.update(jobId, step, {
      status: 'running',
      attempt: options.attempt,
      progress: options.reportsProgress ? 0 : null,
      startedAt: sql`coalesce(${jobSteps.startedAt}, now())`,
    });
    return this.recordError(jobId, step, work);
  }

  /** The last part of a step begun with `start`: it succeeds with `work`. */
  async finish<T>(
    jobId: string,
    step: StepName,
    work: () => Promise<T>,
  ): Promise<T> {
    const result = await this.recordError(jobId, step, work);
    await this.succeed(jobId, step);
    return result;
  }

  private async recordError<T>(
    jobId: string,
    step: StepName,
    work: () => Promise<T>,
  ): Promise<T> {
    try {
      return await work();
    } catch (err) {
      await this.update(jobId, step, {
        errorMessage: toSafeErrorMessage(
          err instanceof Error ? err.message : undefined,
        ),
      });
      throw err;
    }
  }

  private async succeed(
    jobId: string,
    step: StepName,
    options?: Pick<StepRunOptions, 'reportsProgress'>,
  ): Promise<void> {
    await this.update(jobId, step, {
      status: 'succeeded',
      progress: options?.reportsProgress ? 100 : null,
      errorMessage: null,
      completedAt: sql`now()`,
    });
  }

  /** Progress of a running transcode step, 0-100. */
  async recordProgress(
    jobId: string,
    step: StepName,
    percent: number,
  ): Promise<void> {
    const progress = Math.max(0, Math.min(100, Math.floor(percent)));
    await this.db
      .update(jobSteps)
      .set({ progress, updatedAt: sql`now()` })
      .where(
        and(
          openStepsOfOpenJob(this.db, jobId, [step]),
          eq(jobSteps.status, 'running'),
        ),
      );
  }

  private async update(
    jobId: string,
    step: StepName,
    values: PgUpdateSetSource<typeof jobSteps>,
  ): Promise<void> {
    await this.db
      .update(jobSteps)
      .set({ ...values, updatedAt: sql`now()` })
      .where(openStepsOfOpenJob(this.db, jobId, [step]));
  }
}
