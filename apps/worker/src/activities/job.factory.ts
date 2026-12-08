import { randomUUID } from 'node:crypto';
import type { JobStatus } from '@repo/contracts';
import { sourceKey } from '@repo/contracts/uploads';
import { type Database, eq, type JobRecord, jobs } from '@repo/db';

/** Inserts a job directly in the given status, as a test precondition. */
export async function insertJob(
  db: Database,
  status: JobStatus = 'queued',
  overrides: Partial<typeof jobs.$inferInsert> = {},
): Promise<JobRecord> {
  const id = overrides.id ?? randomUUID();
  const [job] = await db
    .insert(jobs)
    .values({
      id,
      status,
      sourceKey: sourceKey(id),
      sourceFilename: 'clip.mp4',
      sourceSizeBytes: 10_604,
      sourceContentType: 'video/mp4',
      ...overrides,
    })
    .returning();
  if (!job) {
    throw new Error('insertJob: insert returned no row');
  }
  return job;
}

export async function getJob(db: Database, id: string): Promise<JobRecord> {
  const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
  if (!job) {
    throw new Error(`getJob: job ${id} not found`);
  }
  return job;
}
