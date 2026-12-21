import { Client, Connection, ScheduleNotFoundError } from '@temporalio/client';
import {
  TEMPORAL_ADDRESS,
  TEMPORAL_NAMESPACE,
  TEST_RECONCILE_SCHEDULE_ID,
  TEST_TASK_QUEUE,
} from './env.js';

/**
 * Runs after the last test. The suite's jobs stop at the review gate, which
 * has no deadline, and its database is recreated on the next run, so without
 * this their workflow runs would wait on the local Temporal server forever,
 * next to an e2e reconcile Schedule that no worker serves between runs.
 *
 * Terminates every run still open on the suite's task queue and deletes its
 * reconcile Schedule. Dev runs (task queue `media-processing`) are left
 * alone. A failure here is reported but doesn't fail the run: the tests have
 * already passed or failed.
 */
export default async function globalTeardown(): Promise<void> {
  let connection: Connection | undefined;
  try {
    connection = await Connection.connect({ address: TEMPORAL_ADDRESS });
    const client = new Client({ connection, namespace: TEMPORAL_NAMESPACE });
    const terminated = await terminateOpenRuns(client);
    const deleted = await deleteReconcileSchedule(client);
    console.log(
      `[e2e teardown] Terminated ${terminated} open run(s) on ${TEST_TASK_QUEUE}${deleted ? `; deleted Schedule ${TEST_RECONCILE_SCHEDULE_ID}` : ''}.`,
    );
  } catch (err) {
    console.warn(
      `[e2e teardown] Could not clean up Temporal: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    await connection?.close();
  }
}

/** Every open run on the suite's task queue (workflows never run on its transcode queue). */
export function openRunsQuery(taskQueue: string): string {
  return `TaskQueue = '${taskQueue}' AND ExecutionStatus = 'Running'`;
}

async function terminateOpenRuns(client: Client): Promise<number> {
  let count = 0;
  for await (const run of client.workflow.list({
    query: openRunsQuery(TEST_TASK_QUEUE),
  })) {
    await client.workflow
      .getHandle(run.workflowId, run.runId)
      .terminate('e2e run finished');
    count += 1;
  }
  return count;
}

async function deleteReconcileSchedule(client: Client): Promise<boolean> {
  try {
    await client.schedule.getHandle(TEST_RECONCILE_SCHEDULE_ID).delete();
    return true;
  } catch (err) {
    if (err instanceof ScheduleNotFoundError) return false;
    throw err;
  }
}
