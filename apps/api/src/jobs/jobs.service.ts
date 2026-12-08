import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  CreateJobRequest,
  Job,
  JobListResponse,
  JobResponse,
} from '@repo/contracts/jobs';
import {
  and,
  type Database,
  desc,
  eq,
  type JobRecord,
  jobs,
  sql,
} from '@repo/db';
import { DRIZZLE_DB } from '../db/database.module.js';
import { JobWorkflowStarter } from './job-workflow.starter.js';

export const START_FAILED_MESSAGE = 'Could not start processing';

@Injectable()
export class JobsService {
  private readonly logger = new Logger(JobsService.name);

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: Database,
    private readonly starter: JobWorkflowStarter,
  ) {}

  /**
   * Records the job as `queued`, then starts its workflow (design D3). If the
   * start fails, the job is marked `failed` so it never stays queued forever,
   * and the caller gets a 503 (design D9).
   */
  async create(input: CreateJobRequest): Promise<JobResponse> {
    const [created] = await this.db.insert(jobs).values({}).returning();
    if (!created) {
      throw new Error('Failed to create job');
    }

    try {
      await this.starter.start({ jobId: created.id, scenario: input.scenario });
    } catch (err) {
      this.logger.error(
        { err, jobId: created.id },
        'Starting the processJob workflow failed',
      );
      await this.markStartFailed(created.id);
      throw new ServiceUnavailableException(START_FAILED_MESSAGE);
    }

    return { job: toJob(created) };
  }

  async list(): Promise<JobListResponse> {
    const rows = await this.db
      .select()
      .from(jobs)
      .orderBy(desc(jobs.createdAt), desc(jobs.id));
    return { jobs: rows.map(toJob) };
  }

  /**
   * Guarded like the worker's writes (design D4): if the start call timed out
   * but Temporal did start the run, the workflow's own guarded writes then
   * become no-ops and the job stays `failed`.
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

function toJob(row: JobRecord): Job {
  return {
    id: row.id,
    status: row.status,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}
