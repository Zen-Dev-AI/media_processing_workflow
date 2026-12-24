import {
  FINAL_JOB_STATUSES,
  FINAL_STEP_STATUSES,
  HLS_RENDITIONS,
  type StepName,
} from '@repo/contracts';
import {
  and,
  type Database,
  eq,
  exists,
  inArray,
  jobs,
  jobSteps,
  notInArray,
  sql,
  type SQL,
} from '@repo/db';
import type { StepSuccess } from '../activities/activities.js';

/**
 * The guard on every step write (add-processing-pipeline design D3): the
 * steps are not final, and neither is their job. A repeated or late write
 * then matches no row and changes nothing.
 */
export function openStepsOfOpenJob(
  db: Database,
  jobId: string,
  steps: readonly StepName[],
): SQL {
  return and(
    eq(jobSteps.jobId, jobId),
    inArray(jobSteps.name, [...steps]),
    notInArray(jobSteps.status, [...FINAL_STEP_STATUSES]),
    exists(
      db
        .select({ id: jobs.id })
        .from(jobs)
        .where(
          and(
            eq(jobs.id, jobSteps.jobId),
            notInArray(jobs.status, [...FINAL_JOB_STATUSES]),
          ),
        ),
    ),
  )!;
}

/** Transcode steps: their progress starts at 0 and ends at 100. */
export function reportsProgress(step: StepName): boolean {
  return step === 'preview' || HLS_RENDITIONS.some((r) => r.step === step);
}

/**
 * Ends a step as `succeeded`, and stores what it found on the job, together.
 * The one owner of this write. Safe to repeat.
 */
export async function recordStepSucceeded(
  db: Database,
  jobId: string,
  step: StepName,
  success: StepSuccess = {},
): Promise<void> {
  const { attempt, startedAt, metadata, captionsLanguage } = success;
  await db.transaction(async (tx) => {
    if (metadata || captionsLanguage) {
      await tx
        .update(jobs)
        .set({
          // Drizzle leaves out what is undefined.
          mediaMetadata: metadata,
          captionsLanguage,
          updatedAt: sql`now()`,
        })
        .where(and(eq(jobs.id, jobId), eq(jobs.status, 'running')));
    }
    await tx
      .update(jobSteps)
      .set({
        status: 'succeeded',
        attempt,
        progress: reportsProgress(step) ? 100 : null,
        errorMessage: null,
        // Null only when an outage lost the start write.
        startedAt: sql`coalesce(${jobSteps.startedAt}, ${startedAt ?? null}::timestamptz, now())`,
        completedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(openStepsOfOpenJob(db, jobId, [step]));
  });
}
