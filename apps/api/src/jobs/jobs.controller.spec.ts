import { randomUUID } from 'node:crypto';
import { TokenService } from '@nestjs/authentication';
import type { INestApplication } from '@nestjs/common';
import { STEP_NAMES } from '@repo/contracts/steps';
import { jobs, sql } from '@repo/db';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { vi } from 'vitest';
import { createAuthTestApp } from '../auth/auth-test-app.factory.js';
import { UsersRepository } from '../auth/users.repository.js';
import { OUTPUT_STORAGE } from '../storage/output-storage.js';
import {
  fakeOutputStorage,
  getJob,
  insertJob,
  insertSteps,
  succeededSteps,
} from './jobs.factory.js';
import { HlsPlaylistsService } from './hls-playlists.service.js';
import { JobReviewer, ReviewRefusedError } from './job-reviewer.js';
import { JobsController } from './jobs.controller.js';
import { JobsService } from './jobs.service.js';

// Over real HTTP, behind the real authentication guard, with the real
// JobsService on PGlite and a fake OutputStorage.
describe('JobsController', () => {
  let testDb: TestDb;
  let app: INestApplication;
  let baseUrl: string;
  let authorization: string;
  const MASTER = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-STREAM-INF:BANDWIDTH=928000,RESOLUTION=640x360',
    '360p/index.m3u8',
    '',
  ].join('\n');
  const RENDITION = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXTINF:6.000000,',
    'segment_00000.ts',
    '#EXTINF:2.500000,',
    'segment_00001.ts',
    '#EXT-X-ENDLIST',
    '',
  ].join('\n');
  const files: Record<string, string> = {};
  const outputs = fakeOutputStorage(files);
  /** Stands in for Temporal: records the decision as the workflow would. */
  const reviewer = { submit: vi.fn() };
  let userId: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    ({ app, baseUrl } = await createAuthTestApp(testDb, {
      controllers: [JobsController],
      providers: [
        JobsService,
        HlsPlaylistsService,
        { provide: OUTPUT_STORAGE, useValue: outputs },
        { provide: JobReviewer, useValue: reviewer },
      ],
    }));
  });

  afterAll(async () => {
    await app.close();
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.reset();
    const user = await app
      .get(UsersRepository)
      .create(`${randomUUID()}@example.com`, 'hash');
    userId = user.id;
    const { accessToken } = await app.get(TokenService).issue(user.id);
    reviewer.submit.mockReset();
    reviewer.submit.mockImplementation(
      async (
        jobId: string,
        review: { decision: string; note: string | null },
      ) => {
        const approved = review.decision === 'approve';
        await testDb.db
          .update(jobs)
          .set({
            status: approved ? 'succeeded' : 'rejected',
            reviewDecision: approved ? 'approve' : 'reject',
            reviewNote: review.note,
            reviewedAt: sql`now()`,
            completedAt: sql`now()`,
          })
          .where(sql`${jobs.id} = ${jobId}`);
        return 'recorded';
      },
    );
    authorization = `Bearer ${accessToken}`;
  });

  const get = (path: string, auth: string | null = authorization) =>
    fetch(`${baseUrl}${path}`, {
      headers: auth ? { authorization: auth } : {},
    });

  describe('GET /jobs', () => {
    it('returns one page and the cursor for the next', async () => {
      for (let day = 1; day <= 3; day++) {
        await insertJob(testDb.db, {
          createdAt: new Date(`2026-01-0${day}T00:00:00.000Z`),
        });
      }

      const first = await get('/jobs?limit=2');
      expect(first.status).toBe(200);
      const page = (await first.json()) as {
        jobs: { createdAt: string }[];
        nextCursor: string | null;
      };
      expect(page.jobs.map((j) => j.createdAt)).toEqual([
        '2026-01-03T00:00:00.000Z',
        '2026-01-02T00:00:00.000Z',
      ]);
      expect(page.nextCursor).toEqual(expect.any(String));

      const next = await get(`/jobs?limit=2&cursor=${page.nextCursor}`);
      expect(await next.json()).toMatchObject({
        jobs: [{ createdAt: '2026-01-01T00:00:00.000Z' }],
        nextCursor: null,
      });
    });

    it.each(['limit=0', 'limit=101', 'limit=abc', 'cursor=not-a-uuid'])(
      'answers 400 for %s',
      async (query) => {
        expect((await get(`/jobs?${query}`)).status).toBe(400);
      },
    );

    it('answers 401 without a token', async () => {
      expect((await get('/jobs', null)).status).toBe(401);
    });
  });

  describe('GET /jobs/:id', () => {
    it('returns the job with its steps and outputs', async () => {
      const job = await insertJob(testDb.db, { status: 'awaiting_review' });
      await insertSteps(testDb.db, job.id, succeededSteps('thumbnail'));

      const res = await get(`/jobs/${job.id}`);

      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        job: {
          id: string;
          steps: unknown[];
          outputs: { thumbnailUrl: string };
        };
      };
      expect(body.job.id).toBe(job.id);
      expect(body.job.steps).toHaveLength(STEP_NAMES.length);
      expect(body.job.outputs.thumbnailUrl).toContain('thumbnail.jpg');
    });

    // The global serializer applies the handler's response schema
    // (use-native-schema-validation D2): fields it does not declare never
    // reach the client.
    it('drops fields the response schema does not declare', async () => {
      const job = await insertJob(testDb.db, { status: 'awaiting_review' });
      const service = app.get(JobsService);
      const original = service.get.bind(service);
      const spy = vi
        .spyOn(service, 'get')
        .mockImplementationOnce(async (id) => {
          const detail = await original(id);
          return {
            ...detail,
            internal: 'top',
            job: { ...detail.job, sourceKey: 'uploads/secret' },
          } as typeof detail;
        });

      const res = await get(`/jobs/${job.id}`);

      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown> & {
        job: Record<string, unknown>;
      };
      expect(body.job['id']).toBe(job.id);
      expect(body).not.toHaveProperty('internal');
      expect(body.job).not.toHaveProperty('sourceKey');
      spy.mockRestore();
    });

    it.each([randomUUID(), 'not-a-uuid'])('answers 404 for %s', async (id) => {
      const res = await get(`/jobs/${id}`);

      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ message: 'Job not found' });
    });

    it('answers 401 without a token', async () => {
      const job = await insertJob(testDb.db);

      expect((await get(`/jobs/${job.id}`, null)).status).toBe(401);
    });
  });

  describe('HLS playlists', () => {
    /** A video job whose 360p rendition and master playlist exist. */
    async function streamJob() {
      const job = await insertJob(testDb.db, { status: 'awaiting_review' });
      await insertSteps(testDb.db, job.id, {
        ...succeededSteps('hls_360p', 'hls_playlist'),
        hls_720p: { status: 'skipped' },
        hls_1080p: { status: 'failed', errorMessage: 'Transcoding failed' },
      });
      files[`jobs/${job.id}/outputs/hls/master.m3u8`] = MASTER;
      files[`jobs/${job.id}/outputs/hls/360p/index.m3u8`] = RENDITION;
      files[`jobs/${job.id}/outputs/hls/1080p/index.m3u8`] = RENDITION;
      return job.id;
    }

    function expectPlaylistHeaders(res: Response) {
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(
        /^application\/vnd\.apple\.mpegurl/,
      );
      expect(res.headers.get('cache-control')).toBe('no-store');
    }

    it('returns the master playlist as stored', async () => {
      const id = await streamJob();

      const res = await get(`/jobs/${id}/hls/master.m3u8`);

      expectPlaylistHeaders(res);
      expect(await res.text()).toBe(MASTER);
    });

    it('replaces each segment line of a rendition playlist with a signed link, leaving tags alone', async () => {
      const id = await streamJob();

      const res = await get(`/jobs/${id}/hls/360p/index.m3u8`);

      expectPlaylistHeaders(res);
      const prefix = `https://media.example/jobs/${id}/outputs/hls/360p`;
      expect(await res.text()).toBe(
        [
          '#EXTM3U',
          '#EXT-X-VERSION:3',
          '#EXT-X-TARGETDURATION:6',
          '#EXT-X-PLAYLIST-TYPE:VOD',
          '#EXTINF:6.000000,',
          `${prefix}/segment_00000.ts?ttl=3600`,
          '#EXTINF:2.500000,',
          `${prefix}/segment_00001.ts?ttl=3600`,
          '#EXT-X-ENDLIST',
          '',
        ].join('\n'),
      );
    });

    it.each([
      ['a rendition that failed', '1080p'],
      ['a skipped rendition', '720p'],
      ['an unknown rendition', '4k'],
    ])('answers 404 for %s', async (_label, rendition) => {
      const id = await streamJob();

      const res = await get(`/jobs/${id}/hls/${rendition}/index.m3u8`);

      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ message: 'Playlist not found' });
    });

    it('answers 404 for an audio-only job, which has no stream', async () => {
      const job = await insertJob(testDb.db, { status: 'awaiting_review' });
      await insertSteps(testDb.db, job.id, {
        ...succeededSteps('preview'),
        hls_360p: { status: 'skipped' },
        hls_playlist: { status: 'skipped' },
      });

      for (const path of ['master.m3u8', '360p/index.m3u8']) {
        expect((await get(`/jobs/${job.id}/hls/${path}`)).status).toBe(404);
      }
      expect(outputs.readText).not.toHaveBeenCalledWith(
        expect.stringContaining(job.id),
      );
    });

    it('answers 404 for an unknown job', async () => {
      expect((await get(`/jobs/${randomUUID()}/hls/master.m3u8`)).status).toBe(
        404,
      );
    });

    it.each(['master.m3u8', '360p/index.m3u8'])(
      'answers 401 for %s without a token',
      async (path) => {
        const id = await streamJob();

        expect((await get(`/jobs/${id}/hls/${path}`, null)).status).toBe(401);
      },
    );
  });

  describe('POST /jobs/:id/review', () => {
    const post = (
      id: string,
      body: unknown,
      auth: string | null = authorization,
    ) =>
      fetch(`${baseUrl}/jobs/${id}/review`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(auth ? { authorization: auth } : {}),
        },
        body: JSON.stringify(body),
      });

    type Body = {
      job: {
        status: string;
        completedAt: string | null;
        review: { decision: string; note: string | null } | null;
      };
      message?: string;
    };

    it('approves: 200 with the job succeeded and the approval recorded', async () => {
      const job = await insertJob(testDb.db, { status: 'awaiting_review' });

      const res = await post(job.id, { decision: 'approve' });

      expect(res.status).toBe(200);
      const body = (await res.json()) as Body;
      expect(body.job).toMatchObject({
        status: 'succeeded',
        completedAt: expect.any(String) as string,
        review: { decision: 'approve', note: null },
      });
      expect(reviewer.submit).toHaveBeenCalledWith(job.id, {
        decision: 'approve',
        note: null,
        reviewerId: userId,
      });
    });

    it('rejects with a note: 200 with the job rejected and the note recorded', async () => {
      const job = await insertJob(testDb.db, { status: 'awaiting_review' });

      const res = await post(job.id, {
        decision: 'reject',
        note: '  Audio out of sync ',
      });

      expect(res.status).toBe(200);
      expect(((await res.json()) as Body).job).toMatchObject({
        status: 'rejected',
        review: { decision: 'reject', note: 'Audio out of sync' },
      });
    });

    it.each([
      ['no note', { decision: 'reject' }],
      ['a blank note', { decision: 'reject', note: '   ' }],
      ['an unknown decision', { decision: 'maybe' }],
      [
        'a note over 1000 characters',
        { decision: 'approve', note: 'x'.repeat(1001) },
      ],
    ])(
      'answers 400 for %s, leaving the job awaiting review',
      async (_label, body) => {
        const job = await insertJob(testDb.db, { status: 'awaiting_review' });

        const res = await post(job.id, body);

        expect(res.status).toBe(400);
        expect(reviewer.submit).not.toHaveBeenCalled();
        expect((await getJob(testDb.db, job.id)).status).toBe(
          'awaiting_review',
        );
      },
    );

    it('answers 400 when the workflow itself requires a note', async () => {
      const job = await insertJob(testDb.db, { status: 'awaiting_review' });
      reviewer.submit.mockRejectedValue(
        new ReviewRefusedError('note-required'),
      );

      const res = await post(job.id, { decision: 'approve' });

      expect(res.status).toBe(400);
    });

    it.each(['running', 'succeeded'] as const)(
      'answers 409 for a %s job and leaves it unchanged',
      async (status) => {
        const job = await insertJob(testDb.db, { status });
        reviewer.submit.mockRejectedValue(
          new ReviewRefusedError('not-awaiting-review'),
        );

        const res = await post(job.id, { decision: 'approve' });

        expect(res.status).toBe(409);
        expect(((await res.json()) as Body).message).toBe(
          'The job is not awaiting review',
        );
        expect(await getJob(testDb.db, job.id)).toEqual(job);
      },
    );

    it.each([randomUUID(), 'not-a-uuid'])('answers 404 for %s', async (id) => {
      const res = await post(id, { decision: 'approve' });

      expect(res.status).toBe(404);
      expect(reviewer.submit).not.toHaveBeenCalled();
    });

    it('answers 202 with the job as it was while the decision is being saved, without Postgres', async () => {
      const job = await insertJob(testDb.db, { status: 'awaiting_review' });
      const read = vi.spyOn(testDb.db, 'select');
      reviewer.submit.mockImplementation(async () => {
        read.mockImplementation(() => {
          throw new Error('connect ECONNREFUSED');
        });
        return 'accepted';
      });

      const res = await post(job.id, { decision: 'approve' }).finally(() =>
        read.mockRestore(),
      );

      expect(res.status).toBe(202);
      expect(((await res.json()) as Body).job).toMatchObject({
        status: 'awaiting_review',
        review: null,
      });
    });

    it('answers 503 when Temporal cannot be reached', async () => {
      const job = await insertJob(testDb.db, { status: 'awaiting_review' });
      reviewer.submit.mockRejectedValue(
        new Error('14 UNAVAILABLE: Connection refused'),
      );

      const res = await post(job.id, { decision: 'approve' });

      expect(res.status).toBe(503);
      expect(((await res.json()) as Body).message).toBe(
        'We could not confirm your decision. It may still go through. ' +
          'You can safely send the same decision again.',
      );
      expect((await getJob(testDb.db, job.id)).status).toBe('awaiting_review');
    });

    it('answers 401 without a token', async () => {
      const job = await insertJob(testDb.db, { status: 'awaiting_review' });

      expect((await post(job.id, { decision: 'approve' }, null)).status).toBe(
        401,
      );
      expect(reviewer.submit).not.toHaveBeenCalled();
    });
  });
});
