import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { sourceKey, uploadKey } from '@repo/contracts/uploads';
import { eq, jobs } from '@repo/db';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import type { JobWorkflowStarter } from '../jobs/job-workflow.starter.js';
import { getJob, insertJob } from '../jobs/jobs.factory.js';
import type { UploadStorage } from '../storage/upload-storage.js';
import { IngestionService, START_FAILED_MESSAGE } from './ingestion.service.js';

const JOB_ID = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';
const MAX_ATTEMPTS = 3;

function s3Event(bucket: string, key: string): string {
  return JSON.stringify({
    Records: [
      {
        eventName: 'ObjectCreated:Post',
        s3: { bucket: { name: bucket }, object: { key, size: 10_604 } },
      },
    ],
  });
}

const uploaded = {
  sizeBytes: 10_604,
  contentType: 'video/mp4',
  originalFilename: 'my clip ü.mp4',
};

// Real SQL on PGlite with fake storage and a fake workflow starter.
describe('IngestionService', () => {
  let testDb: TestDb;
  let service: IngestionService;
  const headUpload = vi.fn<UploadStorage['headUpload']>();
  const start = vi.fn<JobWorkflowStarter['start']>();

  beforeAll(async () => {
    Logger.overrideLogger(false);
    testDb = await createTestDb();
    const settings: Partial<EnvConfig> = {
      INGEST_BUCKET: 'ingest',
      INGESTION_MAX_START_ATTEMPTS: MAX_ATTEMPTS,
    };
    const config = {
      get: (key: keyof EnvConfig) => settings[key],
    } as unknown as ConfigService<EnvConfig, true>;
    service = new IngestionService(
      testDb.db,
      { headUpload, createUploadPost: vi.fn() },
      { start } as unknown as JobWorkflowStarter,
      config,
    );
  });

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    headUpload.mockResolvedValue(uploaded);
    start.mockResolvedValue(undefined);
    await testDb.reset();
  });

  async function jobCount(): Promise<number> {
    const rows = await testDb.db.query.jobs.findMany();
    return rows.length;
  }

  it('creates a queued job from the upload and starts its workflow', async () => {
    const result = await service.handleMessage(
      s3Event('ingest', uploadKey(JOB_ID)),
      1,
    );

    expect(result).toBe('done');
    expect(headUpload).toHaveBeenCalledWith(uploadKey(JOB_ID));
    expect(start).toHaveBeenCalledWith(
      { jobId: JOB_ID },
      {
        filename: uploaded.originalFilename,
        sizeBytes: uploaded.sizeBytes,
        contentType: uploaded.contentType,
      },
    );
    expect(await getJob(testDb.db, JOB_ID)).toMatchObject({
      status: 'queued',
      sourceKey: sourceKey(JOB_ID),
      sourceFilename: 'my clip ü.mp4',
      sourceSizeBytes: 10_604,
      sourceContentType: 'video/mp4',
      mediaMetadata: null,
    });
  });

  it('creates one job when the same event arrives twice', async () => {
    const body = s3Event('ingest', uploadKey(JOB_ID));

    await service.handleMessage(body, 1);
    await service.handleMessage(body, 1);

    expect(await jobCount()).toBe(1);
    // The second start is rejected by Temporal's workflow ID policy and
    // reported as success by the starter.
    expect(start).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['another bucket', s3Event('media', uploadKey(JOB_ID))],
    ['a key outside uploads/', s3Event('ingest', `other/${JOB_ID}`)],
    ['a key without a job id', s3Event('ingest', 'uploads/not-a-uuid')],
  ])('ignores an event for %s', async (_name, body) => {
    expect(await service.handleMessage(body, 1)).toBe('done');

    expect(headUpload).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(await jobCount()).toBe(0);
  });

  it('ignores an event whose object is gone and has no job', async () => {
    headUpload.mockResolvedValueOnce(null);

    expect(
      await service.handleMessage(s3Event('ingest', uploadKey(JOB_ID)), 1),
    ).toBe('done');

    expect(start).not.toHaveBeenCalled();
    expect(await jobCount()).toBe(0);
  });

  it('treats a missing object with an existing job as a late duplicate', async () => {
    await insertJob(testDb.db, { id: JOB_ID, status: 'running' });
    headUpload.mockResolvedValueOnce(null);

    expect(
      await service.handleMessage(s3Event('ingest', uploadKey(JOB_ID)), 1),
    ).toBe('done');

    expect(start).not.toHaveBeenCalled();
    expect((await getJob(testDb.db, JOB_ID)).status).toBe('running');
  });

  it.each(['succeeded', 'rejected', 'failed'] as const)(
    'does not start a job that is already %s',
    async (status) => {
      await insertJob(testDb.db, { id: JOB_ID, status });

      expect(
        await service.handleMessage(s3Event('ingest', uploadKey(JOB_ID)), 1),
      ).toBe('done');

      expect(start).not.toHaveBeenCalled();
      expect((await getJob(testDb.db, JOB_ID)).status).toBe(status);
    },
  );

  it('asks for a retry when the start fails before the last attempt', async () => {
    start.mockRejectedValue(new Error('connect ECONNREFUSED'));

    expect(
      await service.handleMessage(
        s3Event('ingest', uploadKey(JOB_ID)),
        MAX_ATTEMPTS - 1,
      ),
    ).toBe('retry');

    expect(await getJob(testDb.db, JOB_ID)).toMatchObject({
      status: 'queued',
      errorMessage: null,
    });
  });

  it('marks the job failed when the start fails on the last attempt', async () => {
    start.mockRejectedValue(new Error('connect ECONNREFUSED'));

    expect(
      await service.handleMessage(
        s3Event('ingest', uploadKey(JOB_ID)),
        MAX_ATTEMPTS,
      ),
    ).toBe('done');

    const job = await getJob(testDb.db, JOB_ID);
    expect(job).toMatchObject({
      status: 'failed',
      errorMessage: START_FAILED_MESSAGE,
    });
    expect(job.completedAt).not.toBeNull();
  });

  it('starts the job on a later delivery once the start works again', async () => {
    const body = s3Event('ingest', uploadKey(JOB_ID));
    start.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

    expect(await service.handleMessage(body, 1)).toBe('retry');
    expect(await service.handleMessage(body, 2)).toBe('done');

    expect(start).toHaveBeenCalledTimes(2);
    expect(await jobCount()).toBe(1);
    expect((await getJob(testDb.db, JOB_ID)).status).toBe('queued');
  });

  it('leaves a job the workflow already moved on untouched on the last attempt', async () => {
    // The start "timed out" but the run started and marked the job running.
    start.mockImplementationOnce(async () => {
      await testDb.db
        .update(jobs)
        .set({ status: 'running' })
        .where(eq(jobs.id, JOB_ID));
      throw new Error('deadline exceeded');
    });

    await service.handleMessage(
      s3Event('ingest', uploadKey(JOB_ID)),
      MAX_ATTEMPTS,
    );

    expect((await getJob(testDb.db, JOB_ID)).status).toBe('running');
  });

  it.each([
    ['the s3:TestEvent', JSON.stringify({ Event: 's3:TestEvent' })],
    ['an unparseable body', 'not json'],
  ])('drops %s', async (_name, body) => {
    expect(await service.handleMessage(body, 1)).toBe('done');
    expect(await jobCount()).toBe(0);
  });

  it('lets storage errors propagate so the message is retried', async () => {
    headUpload.mockRejectedValueOnce(new Error('socket hang up'));

    await expect(
      service.handleMessage(s3Event('ingest', uploadKey(JOB_ID)), 1),
    ).rejects.toThrow('socket hang up');
  });
});
