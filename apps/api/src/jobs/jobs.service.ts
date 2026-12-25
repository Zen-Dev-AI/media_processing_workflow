import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  type Job,
  type JobDetailResponse,
  JOB_LIST_DEFAULT_LIMIT,
  type JobListQuery,
  type JobListResponse,
  type JobOutputs,
  type ReviewRequest,
  type Step,
} from '@repo/contracts/jobs';
import { STEP_NAMES, type StepName } from '@repo/contracts/steps';
import { captionsKey, previewKey, thumbnailKey } from '@repo/contracts/uploads';
import {
  type Database,
  desc,
  eq,
  type JobRecord,
  jobs,
  type JobStepRecord,
  jobSteps,
  sql,
} from '@repo/db';
import { z } from 'zod';
import { DRIZZLE_DB } from '../db/database.module.js';
import {
  OUTPUT_STORAGE,
  type OutputStorage,
} from '../storage/output-storage.js';
import {
  JobReviewer,
  type ReviewOutcome,
  ReviewRefusedError,
} from './job-reviewer.js';

/** How long the output links in a job detail stay valid (design D7). */
export const OUTPUT_LINK_TTL_SECONDS = 60 * 60;

export const JOB_NOT_FOUND_MESSAGE = 'Job not found';
export const NOT_AWAITING_REVIEW_MESSAGE = 'The job is not awaiting review';
export const NOTE_REQUIRED_MESSAGE = 'A note is required to reject';
export const REVIEW_UNAVAILABLE_MESSAGE =
  'We could not confirm your decision. It may still go through. ' +
  'You can safely send the same decision again.';

const isUuid = (id: string) => z.uuid().safeParse(id).success;

/** A job and its step records, as stored. */
export interface JobWithSteps {
  job: JobRecord;
  steps: JobStepRecord[];
}

@Injectable()
export class JobsService {
  private readonly logger = new Logger(JobsService.name);

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: Database,
    @Inject(OUTPUT_STORAGE) private readonly outputs: OutputStorage,
    private readonly reviewer: JobReviewer,
  ) {}

  /**
   * `GET /jobs`: one page, newest first (harden-for-growth D2). Keyset
   * paging on (created_at, id): the cursor is the last job of the previous
   * page, and its own timestamp is read in SQL, so microseconds never
   * round-trip through a JavaScript Date. Reads one row more than the page
   * to know whether another page follows.
   */
  async list(
    query: JobListQuery = { limit: JOB_LIST_DEFAULT_LIMIT },
  ): Promise<JobListResponse> {
    const { limit, cursor } = query;
    const rows = await this.db
      .select()
      .from(jobs)
      .where(
        cursor
          ? sql`(${jobs.createdAt}, ${jobs.id}) < (select c.created_at, c.id from ${jobs} c where c.id = ${cursor})`
          : undefined,
      )
      .orderBy(desc(jobs.createdAt), desc(jobs.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    return {
      jobs: page.map(toJob),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  /** `GET /jobs/:id` (design D8). */
  async get(id: string): Promise<JobDetailResponse> {
    return this.toDetail(await this.findWithSteps(id));
  }

  private async toDetail({
    job,
    steps,
  }: JobWithSteps): Promise<JobDetailResponse> {
    const succeeded = new Set(
      steps.filter((s) => s.status === 'succeeded').map((s) => s.name),
    );
    return {
      job: {
        ...toJob(job),
        steps: steps.map(toStep),
        outputs: await this.outputLinks(job, succeeded),
      },
    };
  }

  /**
   * `POST /jobs/:id/review` (design D13): the workflow validates and records
   * the decision; the answer is the job as it now is. While the decision is
   * only accepted, that is the job as it was: Postgres may be what is down,
   * so it isn't read again (confirm-accepted-reviews D3).
   */
  async review(
    id: string,
    request: ReviewRequest,
    reviewerId: string,
  ): Promise<{ outcome: ReviewOutcome; response: JobDetailResponse }> {
    const before = await this.findWithSteps(id);
    let outcome: ReviewOutcome;
    try {
      outcome = await this.reviewer.submit(id, {
        decision: request.decision,
        note: request.note ?? null,
        reviewerId,
      });
    } catch (err) {
      if (err instanceof ReviewRefusedError) {
        throw err.reason === 'note-required'
          ? new BadRequestException(NOTE_REQUIRED_MESSAGE)
          : new ConflictException(NOT_AWAITING_REVIEW_MESSAGE);
      }
      this.logger.warn(`Review of job ${id} not confirmed: ${String(err)}`);
      throw new ServiceUnavailableException(REVIEW_UNAVAILABLE_MESSAGE);
    }
    return {
      outcome,
      response:
        outcome === 'recorded'
          ? await this.get(id)
          : await this.toDetail(before),
    };
  }

  /**
   * The job and its steps in step order. Throws 404 for an unknown id and
   * for one that is not a UUID, so ids are not told apart by format.
   */
  async findWithSteps(id: string): Promise<JobWithSteps> {
    if (!isUuid(id)) {
      throw new NotFoundException(JOB_NOT_FOUND_MESSAGE);
    }
    const [job] = await this.db.select().from(jobs).where(eq(jobs.id, id));
    if (!job) {
      throw new NotFoundException(JOB_NOT_FOUND_MESSAGE);
    }
    const steps = await this.db
      .select()
      .from(jobSteps)
      .where(eq(jobSteps.jobId, id));
    steps.sort(
      (a, b) => STEP_NAMES.indexOf(a.name) - STEP_NAMES.indexOf(b.name),
    );
    return { job, steps };
  }

  /** Links only for outputs whose step succeeded. */
  private async outputLinks(
    job: JobRecord,
    succeeded: Set<StepName>,
  ): Promise<JobOutputs> {
    const sign = (key: string) =>
      this.outputs.signReadUrl(key, OUTPUT_LINK_TTL_SECONDS);
    return {
      thumbnailUrl: succeeded.has('thumbnail')
        ? await sign(thumbnailKey(job.id))
        : null,
      preview: succeeded.has('preview')
        ? {
            url: await sign(previewKey(job.id)),
            // As the worker stored it: H.264/AAC for video, AAC for audio.
            contentType: job.mediaMetadata?.video ? 'video/mp4' : 'audio/mp4',
          }
        : null,
      hlsMasterPath: succeeded.has('hls_playlist')
        ? `/jobs/${job.id}/hls/master.m3u8`
        : null,
      captions:
        succeeded.has('captions') && job.captionsLanguage
          ? {
              url: await sign(captionsKey(job.id)),
              language: job.captionsLanguage,
            }
          : null,
    };
  }
}

/** The API shape of a job row. The storage key stays internal. */
export function toJob(row: JobRecord): Job {
  return {
    id: row.id,
    status: row.status,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    source: {
      filename: row.sourceFilename,
      sizeBytes: row.sourceSizeBytes,
      contentType: row.sourceContentType,
    },
    metadata: row.mediaMetadata ?? null,
    // The reviewer's id stays internal: the app has one user (design D8).
    review:
      row.reviewDecision && row.reviewedAt
        ? {
            decision: row.reviewDecision,
            note: row.reviewNote,
            reviewedAt: row.reviewedAt.toISOString(),
          }
        : null,
  };
}

function toStep(row: JobStepRecord): Step {
  return {
    name: row.name,
    status: row.status,
    attempt: row.attempt,
    progress: row.progress,
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    errorMessage: row.errorMessage,
  };
}
