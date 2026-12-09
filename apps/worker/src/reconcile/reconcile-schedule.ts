import {
  type Client,
  ScheduleAlreadyRunning,
  type ScheduleOptions,
  ScheduleOverlapPolicy,
} from '@temporalio/client';
import type { Duration } from '@temporalio/common';

export const RECONCILE_SCHEDULE_ID = 'reconcile-jobs';

/**
 * Creates the `reconcile-jobs` Schedule, or updates it if it exists, so a
 * changed interval or task queue takes effect on the next worker start
 * (add-processing-pipeline design D10). Overlapping runs are skipped.
 */
export async function upsertReconcileSchedule(
  client: Client,
  options: { taskQueue: string; interval: Duration },
): Promise<'created' | 'updated'> {
  const schedule = {
    spec: { intervals: [{ every: options.interval }] },
    action: {
      type: 'startWorkflow',
      workflowType: 'reconcileJobs',
      workflowId: RECONCILE_SCHEDULE_ID,
      taskQueue: options.taskQueue,
      args: [],
    },
    policies: { overlap: ScheduleOverlapPolicy.SKIP },
  } satisfies Omit<ScheduleOptions, 'scheduleId'>;

  try {
    await client.schedule.create({
      scheduleId: RECONCILE_SCHEDULE_ID,
      ...schedule,
    });
    return 'created';
  } catch (err) {
    if (!(err instanceof ScheduleAlreadyRunning)) throw err;
    await client.schedule
      .getHandle(RECONCILE_SCHEDULE_ID)
      .update((previous) => ({ ...schedule, state: previous.state }));
    return 'updated';
  }
}
