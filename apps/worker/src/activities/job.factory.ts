import { randomUUID } from 'node:crypto';
import {
  type JobStatus,
  STEP_NAMES,
  type StepName,
  type StepStatus,
} from '@repo/contracts';
import { sourceKey } from '@repo/contracts/uploads';
import {
  type Database,
  eq,
  type JobRecord,
  jobs,
  type JobStepRecord,
  jobSteps,
  users,
} from '@repo/db';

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

/**
 * Inserts every step record of a job, `pending` unless given, as a test
 * precondition.
 */
export async function insertSteps(
  db: Database,
  jobId: string,
  statuses: Partial<Record<StepName, StepStatus>> = {},
): Promise<void> {
  await db.insert(jobSteps).values(
    STEP_NAMES.map((name) => ({
      jobId,
      name,
      status: statuses[name] ?? 'pending',
    })),
  );
}

/** A job's step records, in step order. */
export async function getSteps(
  db: Database,
  jobId: string,
): Promise<JobStepRecord[]> {
  const rows = await db
    .select()
    .from(jobSteps)
    .where(eq(jobSteps.jobId, jobId));
  return rows.sort(
    (a, b) => STEP_NAMES.indexOf(a.name) - STEP_NAMES.indexOf(b.name),
  );
}

/** Inserts a user (a reviewer) and returns its id. */
export async function insertUser(db: Database): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({ email: `${randomUUID()}@example.com`, passwordHash: 'x' })
    .returning({ id: users.id });
  return user!.id;
}
