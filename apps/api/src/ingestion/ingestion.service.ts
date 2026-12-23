import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isFinalJobStatus, type JobStatus } from '@repo/contracts/jobs';
import { parseUploadKey, sourceKey } from '@repo/contracts/uploads';
import { and, type Database, eq, jobs, sql } from '@repo/db';
import type { EnvConfig } from '../config/env.schema.js';
import { DRIZZLE_DB } from '../db/database.module.js';
import { JobWorkflowStarter } from '../jobs/job-workflow.starter.js';
import {
  UPLOAD_STORAGE,
  type UploadStorage,
} from '../storage/upload-storage.js';
import { type ObjectCreatedRecord, parseS3Message } from './s3-event.js';

export const START_FAILED_MESSAGE = 'Could not start processing';

/**
 * What to do with an event message once handled: `done` deletes it, `retry`
 * leaves it on the queue so it is delivered again after the visibility
 * timeout (design D6, D7).
 */
export type HandleResult = 'done' | 'retry';

/**
 * Turns upload-finished events into jobs (design D7). Events arrive at least
 * once, so every step is safe to repeat: one job per upload, one workflow run
 * per job.
 */
@Injectable()
export class IngestionService {
  private readonly logger = new Logger(IngestionService.name);
  private readonly ingestBucket: string;
  private readonly maxStartAttempts: number;

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: Database,
    @Inject(UPLOAD_STORAGE) private readonly storage: UploadStorage,
    private readonly starter: JobWorkflowStarter,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.ingestBucket = config.get('INGEST_BUCKET', { infer: true });
    this.maxStartAttempts = config.get('INGESTION_MAX_START_ATTEMPTS', {
      infer: true,
    });
  }

  /**
   * Handles one queue message. `receiveCount` is how many times the queue has
   * delivered it, this delivery included.
   */
  async handleMessage(
    body: string,
    receiveCount: number,
  ): Promise<HandleResult> {
    const parsed = parseS3Message(body);
    if (parsed.kind === 'test-event') {
      return 'done';
    }
    if (parsed.kind === 'invalid') {
      this.logger.warn(`Dropping an upload event message: ${parsed.reason}`);
      return 'done';
    }

    let result: HandleResult = 'done';
    for (const record of parsed.records) {
      if ((await this.handleObjectCreated(record, receiveCount)) === 'retry') {
        result = 'retry';
      }
    }
    return result;
  }

  async handleObjectCreated(
    record: ObjectCreatedRecord,
    receiveCount: number,
  ): Promise<HandleResult> {
    // 1. Only objects stored through an upload permission become jobs.
    const jobId =
      record.bucket === this.ingestBucket ? parseUploadKey(record.key) : null;
    if (!jobId) {
      this.logger.warn(
        `Ignoring an event for ${record.bucket}/${record.key}: not an upload`,
      );
      return 'done';
    }

    // 2. The upload may be gone: expired, or already promoted by its job.
    const upload = await this.storage.headUpload(record.key);
    if (!upload) {
      const existing = await this.findStatus(jobId);
      if (!existing) {
        this.logger.warn(`Ignoring an event for ${record.key}: object is gone`);
      }
      return 'done';
    }

    // 3. Record the job once, however often the event arrives.
    await this.db
      .insert(jobs)
      .values({
        id: jobId,
        status: 'queued',
        sourceKey: sourceKey(jobId),
        sourceFilename: upload.originalFilename,
        sourceSizeBytes: upload.sizeBytes,
        sourceContentType: upload.contentType,
      })
      .onConflictDoNothing({ target: jobs.id });

    // 4. A job that already ended (e.g. failed after start retries) stays so.
    const status = await this.findStatus(jobId);
    if (status && isFinalJobStatus(status)) {
      return 'done';
    }

    // 5. Start processing; a run that already exists counts as started.
    try {
      await this.starter.start(
        { jobId },
        {
          filename: upload.originalFilename,
          sizeBytes: upload.sizeBytes,
          contentType: upload.contentType,
        },
      );
      return 'done';
    } catch (err) {
      if (receiveCount >= this.maxStartAttempts) {
        this.logger.error(
          `Could not start processing job ${jobId} after ${receiveCount} attempts: ${String(err)}`,
        );
        await this.markStartFailed(jobId);
        return 'done';
      }
      this.logger.warn(
        `Starting job ${jobId} failed (attempt ${receiveCount} of ${this.maxStartAttempts}), will retry: ${String(err)}`,
      );
      return 'retry';
    }
  }

  private async findStatus(jobId: string): Promise<JobStatus | null> {
    const [row] = await this.db
      .select({ status: jobs.status })
      .from(jobs)
      .where(eq(jobs.id, jobId));
    return row?.status ?? null;
  }

  /**
   * Guarded like the worker's writes: if a timed-out start did reach Temporal
   * and the run already moved the job on, this changes nothing.
   */
  private async markStartFailed(jobId: string): Promise<void> {
    await this.db
      .update(jobs)
      .set({
        status: 'failed',
        errorMessage: START_FAILED_MESSAGE,
        completedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(jobs.id, jobId), eq(jobs.status, 'queued')));
  }
}
