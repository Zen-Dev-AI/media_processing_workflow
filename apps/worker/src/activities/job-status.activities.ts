import { Inject, Injectable, Logger } from '@nestjs/common';
import type { JobStatus } from '@repo/contracts/jobs';
import { STEP_NAMES, type StepName } from '@repo/contracts/steps';
import { and, type Database, eq, inArray, jobs, jobSteps, sql } from '@repo/db';
import { DRIZZLE_DB } from '../db/database.module.js';
import type {
  JobStatusActivitiesApi,
  ReviewInput,
  StepSuccess,
} from './activities.js';
import { toSafeErrorMessage } from './error-message.js';
import {
  openStepsOfOpenJob,
  recordStepSucceeded,
} from '../steps/step-writes.js';

/**
 * Status writes for a job and its steps (walking-skeleton design D3/D4,
 * add-processing-pipeline design D3 and D13). Temporal may run an activity
 * more than once, so every update is guarded by the current status: a repeat
 * or late write matches no row and changes nothing. Final statuses never
 * change. Timestamps come from the database clock, never from workflow code.
 */
@Injectable()
export class JobStatusActivities implements JobStatusActivitiesApi {
  private readonly logger = new Logger(JobStatusActivities.name);

  constructor(@Inject(DRIZZLE_DB) private readonly db: Database) {}

  async markRunning(jobId: string): Promise<JobStatus | null> {
    const { rows, status } = await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(jobs)
        .set({
          status: 'running',
          startedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(and(eq(jobs.id, jobId), eq(jobs.status, 'queued')))
        .returning({ id: jobs.id });
      // Also on a repeat (the job is running already), so a retry after a
      // lost response still creates the rows; existing rows are kept.
      const [job] = await tx
        .select({ status: jobs.status })
        .from(jobs)
        .where(eq(jobs.id, jobId));
      if (job?.status === 'running') {
        await tx
          .insert(jobSteps)
          .values(STEP_NAMES.map((name) => ({ jobId, name })))
          .onConflictDoNothing();
      }
      return { rows: updated.length, status: job?.status ?? null };
    });
    this.logOutcome('running', jobId, rows);
    // The workflow stops when this is not `running` (stop-run-for-ended-job D1).
    return status;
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
        and(
          eq(jobs.id, jobId),
          inArray(jobs.status, ['queued', 'running', 'awaiting_review']),
        ),
      )
      .returning({ id: jobs.id });
    this.logOutcome('failed', jobId, updated.length);
  }

  async markAwaitingReview(jobId: string): Promise<void> {
    const rows = await this.db.transaction(async (tx) => {
      await tx
        .update(jobSteps)
        .set({
          status: 'running',
          attempt: 1,
          startedAt: sql`coalesce(${jobSteps.startedAt}, now())`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            openStepsOfOpenJob(this.db, jobId, ['qc_review']),
            eq(jobSteps.status, 'pending'),
          ),
        );
      const updated = await tx
        .update(jobs)
        .set({ status: 'awaiting_review', updatedAt: sql`now()` })
        .where(and(eq(jobs.id, jobId), eq(jobs.status, 'running')))
        .returning({ id: jobs.id });
      return updated.length;
    });
    this.logOutcome('awaiting_review', jobId, rows);
  }

  async markReviewed(jobId: string, review: ReviewInput): Promise<void> {
    const approved = review.decision === 'approve';
    const rows = await this.db.transaction(async (tx) => {
      // The step first: its guard needs the job still open.
      await tx
        .update(jobSteps)
        .set({
          status: approved ? 'succeeded' : 'failed',
          errorMessage: approved
            ? null
            : toSafeErrorMessage(`Rejected: ${review.note ?? ''}`),
          completedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(openStepsOfOpenJob(this.db, jobId, ['qc_review']));
      const updated = await tx
        .update(jobs)
        .set({
          status: approved ? 'succeeded' : 'rejected',
          reviewDecision: review.decision,
          reviewNote: review.note,
          reviewedAt: sql`now()`,
          reviewedBy: review.reviewerId,
          completedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(and(eq(jobs.id, jobId), eq(jobs.status, 'awaiting_review')))
        .returning({ id: jobs.id });
      return updated.length;
    });
    this.logOutcome(approved ? 'succeeded' : 'rejected', jobId, rows);
  }

  async markStepSucceeded(
    jobId: string,
    step: StepName,
    success: StepSuccess,
  ): Promise<void> {
    await recordStepSucceeded(this.db, jobId, step, success);
  }

  async markStepFailed(
    jobId: string,
    step: StepName,
    errorMessage: string,
  ): Promise<void> {
    await this.db
      .update(jobSteps)
      .set({
        status: 'failed',
        errorMessage: toSafeErrorMessage(errorMessage),
        completedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(openStepsOfOpenJob(this.db, jobId, [step]));
  }

  async markStepsSkipped(
    jobId: string,
    steps: readonly StepName[],
  ): Promise<void> {
    if (steps.length === 0) return;
    await this.db
      .update(jobSteps)
      .set({ status: 'skipped', updatedAt: sql`now()` })
      .where(
        and(
          openStepsOfOpenJob(this.db, jobId, steps),
          eq(jobSteps.status, 'pending'),
        ),
      );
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
