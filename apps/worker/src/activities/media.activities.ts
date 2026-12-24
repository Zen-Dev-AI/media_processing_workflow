import { Inject, Injectable, Logger } from '@nestjs/common';
import type { MediaMetadata } from '@repo/contracts/uploads';
import { and, type Database, eq, jobs, sql } from '@repo/db';
import { Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import { DRIZZLE_DB } from '../db/database.module.js';
import {
  MEDIA_PROBE,
  type MediaProbe,
  UnsupportedMediaError,
} from '../probe/media-probe.js';
import { StepRecorder } from '../steps/step-recorder.js';
import {
  MEDIA_STORAGE,
  type MediaStorage,
  SourceMissingError,
} from '../storage/media-storage.js';
import type {
  MediaActivitiesApi,
  ProbedMedia,
  StepActivityOptions,
  StepAttempt,
} from './activities.js';

/**
 * The `promote` and `probe` steps of processJob (ingestion design D8,
 * add-processing-pipeline design D3 and D4). Each attempt is recorded on its
 * step. Failures that retrying cannot fix (`SourceMissing`,
 * `UnsupportedMedia`) become non-retryable Temporal failures, so the job
 * fails on the first attempt; every other error is retried by the workflow.
 */
@Injectable()
export class MediaActivities implements MediaActivitiesApi {
  private readonly logger = new Logger(MediaActivities.name);

  constructor(
    @Inject(MEDIA_STORAGE) private readonly storage: MediaStorage,
    @Inject(MEDIA_PROBE) private readonly probe: MediaProbe,
    private readonly steps: StepRecorder,
    @Inject(DRIZZLE_DB) private readonly db: Database,
  ) {}

  async promoteSource(
    jobId: string,
    options?: StepActivityOptions,
  ): Promise<StepAttempt> {
    const run = { attempt: attempt(), ...options };
    const { stepAttempt } = await this.steps.run(
      jobId,
      'promote',
      run,
      async () => {
        try {
          await this.storage.promoteSource(jobId);
        } catch (err) {
          throw toActivityError(err);
        }
      },
    );
    return stepAttempt;
  }

  async probeMedia(
    jobId: string,
    options?: StepActivityOptions,
  ): Promise<ProbedMedia> {
    const run = { attempt: attempt(), ...options };
    const { result, stepAttempt } = await this.steps.run(
      jobId,
      'probe',
      run,
      async () => {
        let metadata: MediaMetadata;
        try {
          const url = await this.storage.createReadUrl(jobId);
          metadata = await this.probe.probe(url);
        } catch (err) {
          throw toActivityError(err);
        }
        // Stored before the outputs are made, so a job whose outputs fail still
        // shows it (spec "Metadata before the job ends"). Guarded like status
        // writes.
        if (!options) {
          await this.db
            .update(jobs)
            .set({ mediaMetadata: metadata, updatedAt: sql`now()` })
            .where(and(eq(jobs.id, jobId), eq(jobs.status, 'running')));
        }
        this.logger.log(
          `Job ${jobId}: ${metadata.container.formatName}` +
            `, video ${metadata.video?.codec ?? 'none'}` +
            `, audio ${metadata.audio?.codec ?? 'none'}`,
        );
        return metadata;
      },
    );
    return options ? { ...result, stepAttempt } : result;
  }
}

/** Temporal's attempt number for the running activity. */
export function attempt(): number {
  return Context.current().info.attempt;
}

/** Permanent errors become non-retryable failures typed by the error name. */
function toActivityError(err: unknown): unknown {
  if (
    err instanceof SourceMissingError ||
    err instanceof UnsupportedMediaError
  ) {
    return ApplicationFailure.create({
      message: err.message,
      type: err.name,
      nonRetryable: true,
    });
  }
  return err;
}
