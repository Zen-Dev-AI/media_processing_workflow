import { randomUUID } from 'node:crypto';
import type { JobStatus } from '@repo/contracts/jobs';
import { STEP_NAMES, type StepName } from '@repo/contracts/steps';
import { sourceKey } from '@repo/contracts/uploads';
import { type Database, eq, type JobRecord, jobs, jobSteps } from '@repo/db';
import { vi } from 'vitest';

/** Inserts a job directly in the given state, as a test precondition. */
export async function insertJob(
  db: Database,
  overrides: Partial<typeof jobs.$inferInsert> & { status?: JobStatus } = {},
): Promise<JobRecord> {
  const id = overrides.id ?? randomUUID();
  const [job] = await db
    .insert(jobs)
    .values({
      id,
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
 * Inserts a job's step records as a test precondition: every step, `pending`
 * unless given.
 */
export async function insertSteps(
  db: Database,
  jobId: string,
  steps: Partial<
    Record<
      StepName,
      Partial<Omit<typeof jobSteps.$inferInsert, 'jobId' | 'name'>>
    >
  > = {},
): Promise<void> {
  await db
    .insert(jobSteps)
    .values(STEP_NAMES.map((name) => ({ jobId, name, ...steps[name] })));
}

/** Each named step `succeeded`, for jobs whose outputs exist. */
export function succeededSteps(
  ...names: StepName[]
): Partial<Record<StepName, { status: 'succeeded'; attempt: number }>> {
  return Object.fromEntries(
    names.map((name) => [name, { status: 'succeeded', attempt: 1 }]),
  );
}

/** Fake OutputStorage: deterministic links, playlists from a map. */
export function fakeOutputStorage(files: Record<string, string> = {}) {
  return {
    signReadUrl: vi.fn(
      async (key: string, ttlSeconds: number) =>
        `https://media.example/${key}?ttl=${ttlSeconds}`,
    ),
    readText: vi.fn(async (key: string) => {
      const text = files[key];
      if (text === undefined) throw new Error(`NoSuchKey: ${key}`);
      return text;
    }),
  };
}
