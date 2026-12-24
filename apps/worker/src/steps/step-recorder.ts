import { Inject, Injectable, Logger } from '@nestjs/common';
import type { StepName } from '@repo/contracts/steps';
import {
  and,
  type Database,
  eq,
  isDependencyUnavailable,
  jobSteps,
  type PgUpdateSetSource,
  sql,
} from '@repo/db';
import type {
  StepActivityOptions,
  StepAttempt,
} from '../activities/activities.js';
import { toSafeErrorMessage } from '../activities/error-message.js';
import { DRIZZLE_DB } from '../db/database.module.js';
import {
  openStepsOfOpenJob,
  recordStepSucceeded,
  reportsProgress,
} from './step-writes.js';

/** How long a start or error write may hold up the step's own work. */
export const STEP_WRITE_TIMEOUT_MS = 5_000;

export interface StepRunOptions extends Partial<StepActivityOptions> {
  /** Temporal's attempt number for this run of the activity (1-based). */
  attempt: number;
}

/** What the work returned, and which attempt did it. */
export interface StepRun<T> {
  result: T;
  stepAttempt: StepAttempt;
}

/**
 * Records one attempt of a step activity (add-processing-pipeline design D3).
 * Only the activity sees each attempt, so it records the attempt number and
 * each attempt's error; the workflow records the final failure, because only
 * it knows that no attempt follows, and the success, so that an outage can't
 * cost a step its finished work (ride-out-outages-and-fix-rate-limit-ips D1).
 * Every write is guarded: a step that is final, or whose job is final, never
 * changes.
 */
@Injectable()
export class StepRecorder {
  private readonly logger = new Logger(StepRecorder.name);

  constructor(@Inject(DRIZZLE_DB) private readonly db: Database) {}

  async run<T>(
    jobId: string,
    step: StepName,
    options: StepRunOptions,
    work: () => Promise<T>,
  ): Promise<StepRun<T>> {
    const run = await this.start(jobId, step, options, work);
    await this.succeed(jobId, step, options);
    return run;
  }

  /**
   * The first part of a step that goes on after this activity, such as
   * starting a job in a managed service (add-captions D2). The step stays
   * `running` until `finish`, or until the workflow records its end.
   */
  async start<T>(
    jobId: string,
    step: StepName,
    options: Pick<StepRunOptions, 'attempt'>,
    work: () => Promise<T>,
  ): Promise<StepRun<T>> {
    const { attempt } = options;
    const startedAt = new Date().toISOString();
    try {
      // The first attempt's start time is kept, and so is a previous
      // attempt's error, until the step succeeds (spec "Step retried after
      // an error").
      await withinTimeout(
        this.update(jobId, step, {
          status: 'running',
          attempt,
          progress: reportsProgress(step) ? 0 : null,
          startedAt: sql`coalesce(${jobSteps.startedAt}, now())`,
        }),
      );
    } catch (err) {
      // The work matters more than its record, which the success write fills
      // in later (D2). A query that Postgres refused is a bug, though.
      if (!isUnreachable(err)) throw err;
      this.logger.warn(
        `Job ${jobId} ${step}: start not recorded: ${String(err)}`,
      );
    }
    const result = await this.recordError(jobId, step, work);
    return { result, stepAttempt: { attempt, startedAt } };
  }

  /** The last part of a step begun with `start`: it succeeds with `work`. */
  async finish<T>(
    jobId: string,
    step: StepName,
    work: () => Promise<T>,
    options: Partial<StepActivityOptions> = {},
  ): Promise<T> {
    const result = await this.recordError(jobId, step, work);
    await this.succeed(jobId, step, options);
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
      await withinTimeout(
        this.update(jobId, step, {
          errorMessage: toSafeErrorMessage(
            err instanceof Error ? err.message : undefined,
          ),
        }),
      ).catch((writeError: unknown) => {
        // Never in place of the step's own error, which decides on retries.
        this.logger.warn(
          `Job ${jobId} ${step}: error not recorded: ${String(writeError)}`,
        );
      });
      throw err;
    }
  }

  /**
   * Only for runs started before the workflow recorded successes (D4).
   * Remove it, and the option, with the workflow's patch.
   */
  private async succeed(
    jobId: string,
    step: StepName,
    options: Partial<StepActivityOptions>,
  ): Promise<void> {
    if (options.workflowRecordsSuccess) return;
    await recordStepSucceeded(this.db, jobId, step);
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

class StepWriteTimeoutError extends Error {
  constructor() {
    super(`no answer from Postgres in ${STEP_WRITE_TIMEOUT_MS / 1000} s`);
  }
}

function isUnreachable(err: unknown): boolean {
  return err instanceof StepWriteTimeoutError || isDependencyUnavailable(err);
}

/** Stops waiting for `write`; it may still land later, which its guard allows. */
async function withinTimeout(write: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new StepWriteTimeoutError()),
      STEP_WRITE_TIMEOUT_MS,
    );
  });
  try {
    await Promise.race([write, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
