import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { previewKey, transcribeOutputPrefix } from '@repo/contracts/uploads';
import { and, type Database, eq, jobs, sql } from '@repo/db';
import { captionsJobName } from '../analysis-events/analysis-event.js';
import type { EnvConfig } from '../config/env.schema.js';
import { DRIZZLE_DB } from '../db/database.module.js';
import { StepRecorder } from '../steps/step-recorder.js';
import { MEDIA_STORAGE, type MediaStorage } from '../storage/media-storage.js';
import {
  SPEECH_TRANSCRIBER,
  type SpeechTranscriber,
  type Transcription,
} from '../transcribe/speech-transcriber.js';
import type {
  AnalysisCheck,
  CaptionsActivitiesApi,
  StartedAnalysis,
  StepActivityOptions,
} from './activities.js';
import { attempt } from './media.activities.js';

export const CAPTIONS_START_FAILED_MESSAGE =
  'Could not start the transcription';
export const CAPTIONS_STORE_FAILED_MESSAGE = 'Could not store the captions';

/**
 * The `captions` step of processJob (add-captions D1, D4): one activity
 * starts the transcription, another stores its result. In between, only the
 * workflow waits, so no worker slot is held.
 */
@Injectable()
export class CaptionsActivities implements CaptionsActivitiesApi {
  private readonly logger = new Logger(CaptionsActivities.name);

  constructor(
    @Inject(SPEECH_TRANSCRIBER) private readonly transcriber: SpeechTranscriber,
    @Inject(MEDIA_STORAGE) private readonly storage: MediaStorage,
    private readonly steps: StepRecorder,
    @Inject(DRIZZLE_DB) private readonly db: Database,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async startCaptions(jobId: string): Promise<StartedAnalysis> {
    // Settings are out of the workflow's reach, so it learns from here that
    // the step is off, and records it as skipped.
    if (!this.config.get('CAPTIONS_ENABLED', { infer: true })) {
      return { disabled: true };
    }
    const name = captionsJobName(
      this.config.get('ANALYSIS_JOB_PREFIX', { infer: true })!,
      jobId,
    );
    const { stepAttempt } = await this.steps.start(
      jobId,
      'captions',
      { attempt: attempt() },
      () =>
        this.orShortError(CAPTIONS_START_FAILED_MESSAGE, () =>
          this.transcriber.start({
            name,
            inputKey: previewKey(jobId),
            outputPrefix: transcribeOutputPrefix(jobId),
          }),
        ),
    );
    return { disabled: false, providerJobId: name, ...stepAttempt };
  }

  async checkCaptions(providerJobId: string): Promise<AnalysisCheck> {
    const job = await this.transcriber.describe(providerJobId);
    if (!job) {
      return { status: 'failed', failureReason: 'The transcription is gone' };
    }
    return job.status === 'failed'
      ? { status: 'failed', failureReason: job.failureReason }
      : { status: job.status };
  }

  async finishCaptions(
    jobId: string,
    providerJobId: string,
    options?: StepActivityOptions,
  ): Promise<{ language: string } | undefined> {
    if (!options) {
      await this.finishAndRecord(jobId, providerJobId);
      return undefined;
    }
    // Repeatable: the service job goes only after the workflow has recorded
    // the language (ride-out-outages-and-fix-rate-limit-ips D3).
    const language = await this.steps.finish(
      jobId,
      'captions',
      () =>
        this.orShortError(CAPTIONS_STORE_FAILED_MESSAGE, async () =>
          this.store(jobId, await this.transcriber.describe(providerJobId)),
        ),
      options,
    );
    return { language };
  }

  async removeCaptionsJob(providerJobId: string): Promise<void> {
    // Never fatal: Transcribe drops old jobs itself after 90 days.
    await this.transcriber.delete(providerJobId).catch((err: unknown) => {
      this.logger.warn(
        `Transcription ${providerJobId} not deleted: ${String(err)}`,
      );
    });
  }

  /** For runs started before the workflow recorded successes; see above. */
  private async finishAndRecord(
    jobId: string,
    providerJobId: string,
  ): Promise<void> {
    await this.steps.finish(jobId, 'captions', () =>
      this.orShortError(CAPTIONS_STORE_FAILED_MESSAGE, async () => {
        const job = await this.transcriber.describe(providerJobId);
        // An earlier attempt got as far as deleting the service job, which
        // it does only once the captions are stored.
        if (!job && (await this.hasCaptions(jobId))) return;
        const language = await this.store(jobId, job);
        await this.db
          .update(jobs)
          .set({ captionsLanguage: language, updatedAt: sql`now()` })
          .where(and(eq(jobs.id, jobId), eq(jobs.status, 'running')));
      }),
    );
    await this.removeCaptionsJob(providerJobId);
  }

  /** Copies the finished captions to the job's outputs; their language. */
  private async store(
    jobId: string,
    job: Transcription | null,
  ): Promise<string> {
    if (job?.status !== 'completed') {
      throw new Error(`Transcription is ${job?.status ?? 'missing'}`);
    }
    await this.storage.storeCaptions(jobId, job.subtitleKey);
    this.logger.log(`Job ${jobId}: captions in ${job.language}`);
    return job.language;
  }

  private async hasCaptions(jobId: string): Promise<boolean> {
    const [job] = await this.db
      .select({ language: jobs.captionsLanguage })
      .from(jobs)
      .where(eq(jobs.id, jobId));
    return Boolean(job?.language);
  }

  /** AWS errors may name buckets and roles; the step gets a short line. */
  private async orShortError<T>(
    message: string,
    work: () => Promise<T>,
  ): Promise<T> {
    try {
      return await work();
    } catch (err) {
      this.logger.warn(`${message}: ${String(err)}`);
      throw new Error(message, { cause: err });
    }
  }
}
