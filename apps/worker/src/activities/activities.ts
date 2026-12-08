// The activity surface the workflow sees. Plain TypeScript with no Nest or
// database imports: workflows import this file as a type only (design D6).
import type { JobScenario } from '@repo/contracts';

export interface JobStatusActivitiesApi {
  /** queued -> running. No-op if the job is not `queued`. */
  markRunning(jobId: string): Promise<void>;
  /** running -> succeeded. No-op if the job is not `running`. */
  markSucceeded(jobId: string): Promise<void>;
  /** queued | running -> failed. No-op if the job is already final. */
  markFailed(jobId: string, errorMessage: string): Promise<void>;
}

export interface ProcessingActivitiesApi {
  /** Placeholder processing step (temporary, driven by the job's scenario). */
  simulateProcessing(scenario: JobScenario): Promise<void>;
}

export type JobActivities = JobStatusActivitiesApi & ProcessingActivitiesApi;
