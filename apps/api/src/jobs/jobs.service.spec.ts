import type { MediaMetadata } from '@repo/contracts';
import {
  JobDetailResponseSchema,
  JobListResponseSchema,
} from '@repo/contracts/jobs';
import { STEP_NAMES } from '@repo/contracts/steps';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { NotFoundException } from '@nestjs/common';
import { vi } from 'vitest';
import type { JobReviewer } from './job-reviewer.js';
import {
  fakeOutputStorage,
  insertJob,
  insertSteps,
  succeededSteps,
} from './jobs.factory.js';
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
  const outputs = fakeOutputStorage();
  const reviewer = { submit: vi.fn() } as unknown as JobReviewer;

  beforeAll(async () => {
    testDb = await createTestDb();
    service = new JobsService(testDb.db, outputs, reviewer);
  });

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  describe('list', () => {
    it('returns an empty list when there are no jobs', async () => {
      expect(await service.list()).toEqual({ jobs: [], nextCursor: null });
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

    it('pages newest first with a cursor, ending with a null cursor', async () => {
      // Five jobs created in the same microsecond: the id breaks the tie.
      const createdAt = new Date('2026-01-01T00:00:00.000Z');
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        ids.push((await insertJob(testDb.db, { createdAt })).id);
      }
      const newest = await insertJob(testDb.db, {
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
      });
      const expected = [newest.id, ...ids.sort().reverse()];

      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await service.list({ limit: 2, cursor });
        expect(JobListResponseSchema.parse(page)).toEqual(page);
        seen.push(...page.jobs.map((j) => j.id));
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor);

      expect(seen).toEqual(expected);
      expect(pages).toBe(3);
    });

    it('keeps later pages stable when a newer job arrives between pages', async () => {
      for (let day = 1; day <= 3; day++) {
        await insertJob(testDb.db, {
          createdAt: new Date(`2026-01-0${day}T00:00:00.000Z`),
        });
      }
      const first = await service.list({ limit: 2 });
      await insertJob(testDb.db, {
        createdAt: new Date('2026-01-09T00:00:00.000Z'),
      });

      const second = await service.list({
        limit: 2,
        cursor: first.nextCursor ?? undefined,
      });

      expect(second.jobs).toHaveLength(1);
      expect(second.jobs[0]?.createdAt).toBe('2026-01-01T00:00:00.000Z');
      expect(second.nextCursor).toBeNull();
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

  describe('get', () => {
    const ALL_OUTPUTS = succeededSteps(
      'promote',
      'probe',
      'thumbnail',
      'preview',
      'captions',
      'hls_360p',
      'hls_playlist',
      'qc_review',
    );

    it('returns a succeeded video job with its 10 steps in step order and its output links', async () => {
      const job = await insertJob(testDb.db, {
        status: 'succeeded',
        captionsLanguage: 'en-US',
        mediaMetadata: metadata,
      });
      // Inserted out of order: the response is in step order anyway.
      await insertSteps(testDb.db, job.id, {
        ...ALL_OUTPUTS,
        hls_720p: { status: 'skipped' },
        hls_1080p: { status: 'skipped' },
        preview: {
          status: 'succeeded',
          attempt: 2,
          progress: 100,
          startedAt: new Date('2026-01-01T00:00:01.000Z'),
          completedAt: new Date('2026-01-01T00:00:03.000Z'),
          errorMessage: null,
        },
      });

      const result = await service.get(job.id);

      expect(JobDetailResponseSchema.parse(result)).toBeTruthy();
      expect(result.job).toMatchObject({ id: job.id, status: 'succeeded' });
      expect(result.job.steps.map((s) => s.name)).toEqual([...STEP_NAMES]);
      expect(result.job.steps.find((s) => s.name === 'preview')).toEqual({
        name: 'preview',
        status: 'succeeded',
        attempt: 2,
        progress: 100,
        startedAt: '2026-01-01T00:00:01.000Z',
        completedAt: '2026-01-01T00:00:03.000Z',
        errorMessage: null,
      });
      expect(result.job.outputs).toEqual({
        thumbnailUrl: `https://media.example/jobs/${job.id}/outputs/thumbnail.jpg?ttl=3600`,
        preview: {
          url: `https://media.example/jobs/${job.id}/outputs/preview.mp4?ttl=3600`,
          contentType: 'video/mp4',
        },
        hlsMasterPath: `/jobs/${job.id}/hls/master.m3u8`,
        captions: {
          url: `https://media.example/jobs/${job.id}/outputs/captions.vtt?ttl=3600`,
          language: 'en-US',
        },
      });
    });

    it('gives an audio-only preview the audio/mp4 type, and no thumbnail or stream', async () => {
      const job = await insertJob(testDb.db, {
        status: 'awaiting_review',
        mediaMetadata: { ...metadata, video: null },
      });
      await insertSteps(testDb.db, job.id, {
        ...succeededSteps('promote', 'probe', 'preview'),
        thumbnail: { status: 'skipped' },
        hls_360p: { status: 'skipped' },
        hls_playlist: { status: 'skipped' },
      });

      const { outputs: links } = (await service.get(job.id)).job;

      expect(links.thumbnailUrl).toBeNull();
      expect(links.preview?.contentType).toBe('audio/mp4');
      expect(links.hlsMasterPath).toBeNull();
    });

    it('links only outputs whose step succeeded', async () => {
      const job = await insertJob(testDb.db, {
        status: 'running',
        mediaMetadata: metadata,
      });
      await insertSteps(testDb.db, job.id, {
        ...succeededSteps('promote', 'probe', 'thumbnail'),
        preview: { status: 'running', attempt: 1, progress: 40 },
        hls_360p: {
          status: 'failed',
          attempt: 3,
          errorMessage: 'Transcoding failed',
        },
      });

      const result = await service.get(job.id);

      expect(result.job.outputs).toEqual({
        thumbnailUrl: expect.stringContaining('thumbnail.jpg') as string,
        preview: null,
        hlsMasterPath: null,
        captions: null,
      });
      expect(result.job.steps.find((s) => s.name === 'hls_360p')).toMatchObject(
        {
          status: 'failed',
          errorMessage: 'Transcoding failed',
        },
      );
    });

    it('returns a job processed before steps existed with no steps and no links', async () => {
      const job = await insertJob(testDb.db, {
        status: 'succeeded',
        mediaMetadata: metadata,
      });

      const result = await service.get(job.id);

      expect(result.job.steps).toEqual([]);
      expect(result.job.outputs).toEqual({
        thumbnailUrl: null,
        preview: null,
        hlsMasterPath: null,
        captions: null,
      });
    });

    it.each(['0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b', 'not-a-uuid', '1'])(
      'throws 404 for %s',
      async (id) => {
        await expect(service.get(id)).rejects.toThrow(NotFoundException);
      },
    );
  });
});
