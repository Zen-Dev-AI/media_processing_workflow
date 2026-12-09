import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ProcessJobResult } from '@repo/contracts/processing';
import { STEP_NAMES } from '@repo/contracts/steps';
import {
  and,
  asc,
  type Database,
  eq,
  inArray,
  jobs,
  jobSteps,
  lt,
  sql,
} from '@repo/db';
import {
  type Client,
  WorkflowFailedError,
  WorkflowNotFoundError,
} from '@temporalio/client';
import type {
  ReconcileActivitiesApi,
  ReconcileOutcome,
} from '../activities/activities.js';
import { toSafeErrorMessage } from '../activities/error-message.js';
import { DRIZZLE_DB } from '../db/database.module.js';
import { openStepsOfOpenJob } from '../steps/step-writes.js';
import { TEMPORAL_CLIENT } from '../temporal/temporal-client.module.js';

/** The job's error message when its run was stopped from outside. */
export const ENDED_UNEXPECTEDLY_MESSAGE = 'Processing ended unexpectedly';

/** Jobs untouched for this long are checked (design D10). */
export const STALE_AFTER = '2 minutes';
/** At most this many jobs per reconcile run. */
export const RECONCILE_BATCH_SIZE = 100;

const OPEN_JOB_STATUSES = ['queued', 'running', 'awaiting_review'] as const;

/**
 * Finds jobs whose processing run ended without the job's status being
 * written, and writes the run's outcome (add-processing-pipeline design
 * D10). Uses the same guards as the status activities, so a reconcile racing
 * a late status write cannot change a final status.
 */
@Injectable()
export class ReconcileActivities implements ReconcileActivitiesApi {
  private readonly logger = new Logger(ReconcileActivities.name);

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: Database,
    @Inject(TEMPORAL_CLIENT) private readonly client: Client,
  ) {}

  async findUnfinishedJobs(): Promise<string[]> {
    const rows = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          inArray(jobs.status, [...OPEN_JOB_STATUSES]),
          lt(jobs.updatedAt, sql`now() - ${STALE_AFTER}::interval`),
        ),
      )
      .orderBy(asc(jobs.updatedAt))
      .limit(RECONCILE_BATCH_SIZE);
    return rows.map((row) => row.id);
  }

  async reconcileJob(jobId: string): Promise<ReconcileOutcome> {
    // The run's workflow ID is the job id (walking-skeleton D5).
    const handle = this.client.workflow.getHandle(jobId);
    let status: string;
    try {
      status = (await handle.describe()).status.name;
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) return 'unchanged';
      throw err;
    }

    switch (status) {
      case 'COMPLETED': {
        const result = (await handle.result()) as ProcessJobResult;
        return this.complete(jobId, result);
      }
      case 'FAILED': {
        const err = await handle.result().then(
          () => undefined,
          (e: unknown) => e,
        );
        const message =
          err instanceof WorkflowFailedError ? err.cause?.message : undefined;
        return this.fail(jobId, message ?? 'Processing failed');
      }
      case 'TERMINATED':
      case 'TIMED_OUT':
      case 'CANCELLED':
        return this.fail(jobId, ENDED_UNEXPECTEDLY_MESSAGE);
      default:
        // RUNNING, including a job waiting for review however long.
        return 'unchanged';
    }
  }

  /** The run completed: approved or rejected, as its result says. */
  private async complete(
    jobId: string,
    result: ProcessJobResult,
  ): Promise<ReconcileOutcome> {
    const approved = result.status === 'succeeded';
    const rows = await this.db.transaction(async (tx) => {
      // Steps first: their guard needs the job still open.
      await tx
        .update(jobSteps)
        .set({
          status: approved ? 'succeeded' : 'failed',
          errorMessage: approved
            ? null
            : toSafeErrorMessage(`Rejected: ${result.note ?? ''}`),
          completedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            openStepsOfOpenJob(this.db, jobId, ['qc_review']),
            eq(jobSteps.status, 'running'),
          ),
        );
      await this.skipPendingSteps(tx, jobId);
      return tx
        .update(jobs)
        .set({
          status: result.status,
          reviewDecision: approved ? 'approve' : 'reject',
          reviewNote: result.note,
          reviewedAt: sql`coalesce(${jobs.reviewedAt}, now())`,
          completedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(this.openJob(jobId))
        .returning({ id: jobs.id });
    });
    return this.outcome(jobId, result.status, rows.length);
  }

  /** The run failed or was stopped: the job and its open steps fail. */
  private async fail(
    jobId: string,
    message: string,
  ): Promise<ReconcileOutcome> {
    const errorMessage = toSafeErrorMessage(message);
    const rows = await this.db.transaction(async (tx) => {
      await tx
        .update(jobSteps)
        .set({
          status: 'failed',
          errorMessage,
          completedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            openStepsOfOpenJob(this.db, jobId, STEP_NAMES),
            eq(jobSteps.status, 'running'),
          ),
        );
      await this.skipPendingSteps(tx, jobId);
      return tx
        .update(jobs)
        .set({
          status: 'failed',
          errorMessage,
          completedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(this.openJob(jobId))
        .returning({ id: jobs.id });
    });
    return this.outcome(jobId, 'failed', rows.length);
  }

  private async skipPendingSteps(
    tx: Pick<Database, 'update'>,
    jobId: string,
  ): Promise<void> {
    await tx
      .update(jobSteps)
      .set({ status: 'skipped', updatedAt: sql`now()` })
      .where(
        and(
          openStepsOfOpenJob(this.db, jobId, STEP_NAMES),
          eq(jobSteps.status, 'pending'),
        ),
      );
  }

  private openJob(jobId: string) {
    return and(
      eq(jobs.id, jobId),
      inArray(jobs.status, [...OPEN_JOB_STATUSES]),
    );
  }

  private outcome(
    jobId: string,
    status: Exclude<ReconcileOutcome, 'unchanged'>,
    rows: number,
  ): ReconcileOutcome {
    if (rows === 0) return 'unchanged';
    this.logger.warn(`Job ${jobId} reconciled -> ${status}`);
    return status;
  }
}
