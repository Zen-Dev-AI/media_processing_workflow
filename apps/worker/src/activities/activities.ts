// The activity surface the workflow sees. Plain TypeScript with no Nest or
// database imports: workflows import this file as a type only (design D6).
import type { MediaMetadata } from '@repo/contracts/uploads';

export interface JobStatusActivitiesApi {
  /** queued -> running. No-op if the job is not `queued`. */
  markRunning(jobId: string): Promise<void>;
  /**
   * running -> succeeded, storing the metadata in the same update.
   * No-op if the job is not `running`.
   */
  markSucceeded(jobId: string, metadata: MediaMetadata): Promise<void>;
  /** queued | running -> failed. No-op if the job is already final. */
  markFailed(jobId: string, errorMessage: string): Promise<void>;
}

export interface MediaActivitiesApi {
  /**
   * Moves the job's upload to its long-term source key. Safe to repeat.
   * Fails with type `SourceMissing` (not retryable) when the file is gone.
   */
  promoteSource(jobId: string): Promise<void>;
  /**
   * Reads the source file's metadata. Fails with type `UnsupportedMedia`
   * (not retryable) when it is not audio or video.
   */
  probeMedia(jobId: string): Promise<MediaMetadata>;
}

export type JobActivities = JobStatusActivitiesApi & MediaActivitiesApi;
