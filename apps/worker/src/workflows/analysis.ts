// Waiting for a managed analysis service, in workflow code (add-captions D2,
// D3). Deterministic: signals and timers only.
import {
  ActivityFailure,
  condition,
  defineSignal,
  setHandler,
} from '@temporalio/workflow';
import type { AnalysisCheck } from '../activities/activities.js';
import {
  ANALYSIS_JOB_ENDED_SIGNAL,
  type AnalysisJobEnded,
} from '../analysis-events/analysis-job-ended.js';

export const analysisJobEnded = defineSignal<[AnalysisJobEnded]>(
  ANALYSIS_JOB_ENDED_SIGNAL,
);

/** How long to wait for an event before asking the service itself. */
export const ANALYSIS_CHECK_INTERVAL = '10 minutes';
/** Checks before giving up: one hour after the service job started. */
export const ANALYSIS_MAX_CHECKS = 6;

/** Waits for one service job, by the ID its start activity returned. */
export type AwaitAnalysisJob = (
  providerJobId: string,
  check: () => Promise<AnalysisCheck>,
) => Promise<void>;

/**
 * Registers the signal handler and returns the wait. Call it before the
 * run's first `await`, so an event that beats the wait is kept. The first
 * result per service job wins; a repeated event changes nothing.
 */
export function analysisJobs(): AwaitAnalysisJob {
  const ended = new Map<string, AnalysisCheck>();
  setHandler(analysisJobEnded, (event) => {
    if (!ended.has(event.providerJobId)) {
      ended.set(event.providerJobId, event);
    }
  });

  return async (providerJobId, check) => {
    for (let checks = 0; checks < ANALYSIS_MAX_CHECKS; checks++) {
      const signalled = await condition(
        () => ended.has(providerJobId),
        ANALYSIS_CHECK_INTERVAL,
      );
      const result = signalled
        ? ended.get(providerJobId)!
        : await checkOrRunning(check);
      if (result.status === 'completed') return;
      if (result.status === 'failed') {
        throw new Error(result.failureReason ?? 'Analysis failed');
      }
    }
    throw new Error('Timed out');
  };
}

/** A check that fails says nothing about the job, so the wait goes on. */
async function checkOrRunning(
  check: () => Promise<AnalysisCheck>,
): Promise<AnalysisCheck> {
  try {
    return await check();
  } catch (err) {
    if (err instanceof ActivityFailure) return { status: 'running' };
    throw err;
  }
}
