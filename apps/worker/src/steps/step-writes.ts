import {
  FINAL_JOB_STATUSES,
  FINAL_STEP_STATUSES,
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
  type SQL,
} from '@repo/db';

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
