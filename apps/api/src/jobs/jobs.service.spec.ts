import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { JobListResponseSchema, JobResponseSchema } from '@repo/contracts/jobs';
import { eq, jobs as jobsTable } from '@repo/db';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { vi } from 'vitest';
import type { JobWorkflowStarter } from './job-workflow.starter.js';
import { getJob, insertJob } from './jobs.factory.js';
import { JobsService, START_FAILED_MESSAGE } from './jobs.service.js';

// Real SQL on PGlite (design D13) with a fake workflow starter.
describe('JobsService', () => {
  let testDb: TestDb;
  const start = vi.fn<JobWorkflowStarter['start']>();
  let service: JobsService;

  beforeAll(async () => {
    Logger.overrideLogger(false);
    testDb = await createTestDb();
    service = new JobsService(testDb.db, {
      start,
    } as unknown as JobWorkflowStarter);
  });

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    start.mockResolvedValue(undefined);
    await testDb.reset();
  });

  describe('create', () => {
    it('records a queued job and starts its workflow with the scenario', async () => {
      const { job } = await service.create({ scenario: 'fail' });

      expect(JobResponseSchema.parse({ job })).toBeTruthy();
      expect(job).toMatchObject({
        status: 'queued',
        errorMessage: null,
        startedAt: null,
        completedAt: null,
      });
      expect(start).toHaveBeenCalledWith({ jobId: job.id, scenario: 'fail' });
      expect((await getJob(testDb.db, job.id)).status).toBe('queued');
    });

    it('marks the job failed and throws 503 when the workflow cannot start', async () => {
      start.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

      await expect(service.create({ scenario: 'succeed' })).rejects.toThrow(
        ServiceUnavailableException,
      );

      const { jobs } = await service.list();
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        status: 'failed',
        errorMessage: START_FAILED_MESSAGE,
      });
      expect(jobs[0]?.completedAt).not.toBeNull();
    });

    it('leaves a job the workflow already moved on untouched', async () => {
      // Start call "timed out" but the run started and marked the job running.
      start.mockImplementationOnce(async ({ jobId }) => {
        await testDb.db
          .update(jobsTable)
          .set({ status: 'running' })
          .where(eq(jobsTable.id, jobId));
        throw new Error('deadline exceeded');
      });

      await expect(service.create({ scenario: 'succeed' })).rejects.toThrow(
        ServiceUnavailableException,
      );

      const { jobs } = await service.list();
      expect(jobs[0]?.status).toBe('running');
    });
  });

  describe('list', () => {
    it('returns an empty list when there are no jobs', async () => {
      expect(await service.list()).toEqual({ jobs: [] });
    });

    it('lists jobs newest first with ISO timestamps', async () => {
      const older = await insertJob(testDb.db, {
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const newer = await insertJob(testDb.db, {
        status: 'failed',
        errorMessage: 'Simulated processing failure',
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
        startedAt: new Date('2026-01-02T00:00:01.000Z'),
        completedAt: new Date('2026-01-02T00:00:05.000Z'),
      });

      const result = await service.list();

      expect(JobListResponseSchema.parse(result)).toBeTruthy();
      expect(result.jobs.map((j) => j.id)).toEqual([newer.id, older.id]);
      expect(result.jobs[0]).toMatchObject({
        status: 'failed',
        errorMessage: 'Simulated processing failure',
        createdAt: '2026-01-02T00:00:00.000Z',
        startedAt: '2026-01-02T00:00:01.000Z',
        completedAt: '2026-01-02T00:00:05.000Z',
      });
      expect(result.jobs[1]).toMatchObject({
        status: 'queued',
        startedAt: null,
        completedAt: null,
      });
    });
  });
});
