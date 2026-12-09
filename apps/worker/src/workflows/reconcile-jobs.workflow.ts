// Runs in Temporal's deterministic workflow sandbox; see
// process-job.workflow.ts for what may be imported here.
import { proxyActivities } from '@temporalio/workflow';
import type { ReconcileActivitiesApi } from '../activities/activities.js';

const { findUnfinishedJobs, reconcileJob } =
  proxyActivities<ReconcileActivitiesApi>({
    startToCloseTimeout: '30 seconds',
    retry: { maximumAttempts: 3, initialInterval: '1 second' },
  });

export interface ReconcileJobsResult {
  checked: number;
  reconciled: number;
  /** Jobs whose check failed; the next run tries them again. */
  errors: number;
}

/**
 * Started by the `reconcile-jobs-<task queue>` Schedule (add-processing-pipeline design
 * D10): finds jobs not updated for a while and writes the outcome of any
 * whose run has ended. One job at a time, so a long list never floods
 * Temporal or Postgres; one failing job does not stop the others.
 */
export async function reconcileJobs(): Promise<ReconcileJobsResult> {
  const jobIds = await findUnfinishedJobs();
  const result: ReconcileJobsResult = {
    checked: jobIds.length,
    reconciled: 0,
    errors: 0,
  };
  for (const jobId of jobIds) {
    try {
      if ((await reconcileJob(jobId)) !== 'unchanged') result.reconciled++;
    } catch {
      result.errors++;
    }
  }
  return result;
}
