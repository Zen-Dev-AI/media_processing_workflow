import type { MediaMetadata } from '@repo/contracts';
import { JobListResponseSchema } from '@repo/contracts/jobs';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { insertJob } from './jobs.factory.js';
import { JobsService } from './jobs.service.js';

const metadata: MediaMetadata = {
  container: {
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    durationSeconds: 1,
    bitRate: 84_832,
  },
  video: { codec: 'h264', width: 320, height: 240, frameRate: 25 },
  audio: { codec: 'aac', channels: 1, sampleRate: 44_100 },
};

// Real SQL on PGlite (walking-skeleton design D13).
describe('JobsService', () => {
  let testDb: TestDb;
  let service: JobsService;

  beforeAll(async () => {
    testDb = await createTestDb();
    service = new JobsService(testDb.db);
  });

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.reset();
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
        errorMessage: 'Unsupported media: no audio or video stream found',
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
        startedAt: new Date('2026-01-02T00:00:01.000Z'),
        completedAt: new Date('2026-01-02T00:00:05.000Z'),
      });

      const result = await service.list();

      expect(JobListResponseSchema.parse(result)).toBeTruthy();
      expect(result.jobs.map((j) => j.id)).toEqual([newer.id, older.id]);
      expect(result.jobs[0]).toMatchObject({
        status: 'failed',
        errorMessage: 'Unsupported media: no audio or video stream found',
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

    it('includes the source file but not its storage key', async () => {
      await insertJob(testDb.db, {
        sourceFilename: 'my clip ü.mp4',
        sourceSizeBytes: 524_288_000,
        sourceContentType: 'video/quicktime',
      });

      const [job] = (await service.list()).jobs;

      expect(job?.source).toEqual({
        filename: 'my clip ü.mp4',
        sizeBytes: 524_288_000,
        contentType: 'video/quicktime',
      });
      expect(JSON.stringify(job)).not.toContain('jobs/');
    });

    it('returns metadata once set, null before', async () => {
      const pending = await insertJob(testDb.db, {
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const done = await insertJob(testDb.db, {
        status: 'succeeded',
        mediaMetadata: metadata,
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
      });

      const { jobs } = await service.list();

      expect(jobs.find((j) => j.id === done.id)?.metadata).toEqual(metadata);
      expect(jobs.find((j) => j.id === pending.id)?.metadata).toBeNull();
    });

    it('returns the review once made, null before', async () => {
      const waiting = await insertJob(testDb.db, {
        status: 'awaiting_review',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const rejected = await insertJob(testDb.db, {
        status: 'rejected',
        reviewDecision: 'reject',
        reviewNote: 'Audio out of sync',
        reviewedAt: new Date('2026-01-03T00:00:00.000Z'),
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
      });

      const response = await service.list();

      expect(JobListResponseSchema.parse(response)).toEqual(response);
      const { jobs } = response;
      expect(jobs.find((j) => j.id === rejected.id)?.review).toEqual({
        decision: 'reject',
        note: 'Audio out of sync',
        reviewedAt: '2026-01-03T00:00:00.000Z',
      });
      expect(jobs.find((j) => j.id === waiting.id)?.review).toBeNull();
    });
  });
});
