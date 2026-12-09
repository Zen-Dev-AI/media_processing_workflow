import {
  type Client,
  ScheduleAlreadyRunning,
  type ScheduleOptions,
  ScheduleOverlapPolicy,
} from '@temporalio/client';
import type { Duration } from '@temporalio/common';

/**
 * The Schedule's id, which is also its runs' workflow id:
 * `reconcile-jobs-<task queue>`. One per task queue, so workers for other
 * queues on the same Temporal server (the e2e suite's next to dev's) each
 * keep their own Schedule, against their own database.
 */
export function reconcileScheduleId(taskQueue: string): string {
  return `reconcile-jobs-${taskQueue}`;
}

/**
 * Creates the task queue's reconcile Schedule, or updates it if it exists,
 * so a changed interval takes effect on the next worker start
 * (add-processing-pipeline design D10). Overlapping runs are skipped.
 */
export async function upsertReconcileSchedule(
  client: Client,
  options: { taskQueue: string; interval: Duration },
): Promise<'created' | 'updated'> {
  const scheduleId = reconcileScheduleId(options.taskQueue);
  const schedule = {
    spec: { intervals: [{ every: options.interval }] },
    action: {
      type: 'startWorkflow',
      workflowType: 'reconcileJobs',
      workflowId: scheduleId,
      taskQueue: options.taskQueue,
      args: [],
    },
    policies: { overlap: ScheduleOverlapPolicy.SKIP },
  } satisfies Omit<ScheduleOptions, 'scheduleId'>;

  try {
    await client.schedule.create({
      scheduleId,
      ...schedule,
    });
    return 'created';
  } catch (err) {
    if (!(err instanceof ScheduleAlreadyRunning)) throw err;
    await client.schedule
      .getHandle(scheduleId)
      .update((previous) => ({ ...schedule, state: previous.state }));
    return 'updated';
  }
}
