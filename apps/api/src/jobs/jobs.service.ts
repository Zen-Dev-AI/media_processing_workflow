import { Inject, Injectable } from '@nestjs/common';
import type { Job, JobListResponse } from '@repo/contracts/jobs';
import { type Database, desc, type JobRecord, jobs } from '@repo/db';
import { DRIZZLE_DB } from '../db/database.module.js';

@Injectable()
export class JobsService {
  constructor(@Inject(DRIZZLE_DB) private readonly db: Database) {}

  async list(): Promise<JobListResponse> {
    const rows = await this.db
      .select()
      .from(jobs)
      .orderBy(desc(jobs.createdAt), desc(jobs.id));
    return { jobs: rows.map(toJob) };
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
