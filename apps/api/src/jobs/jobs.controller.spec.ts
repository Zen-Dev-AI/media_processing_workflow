import { randomUUID } from 'node:crypto';
import { TokenService } from '@nestjs/authentication';
import type { INestApplication } from '@nestjs/common';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { createAuthTestApp } from '../auth/auth-test-app.factory.js';
import { UsersRepository } from '../auth/users.repository.js';
import { OUTPUT_STORAGE } from '../storage/output-storage.js';
import {
  fakeOutputStorage,
  insertJob,
  insertSteps,
  succeededSteps,
} from './jobs.factory.js';
import { HlsPlaylistsService } from './hls-playlists.service.js';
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

  beforeAll(async () => {
    testDb = await createTestDb();
    ({ app, baseUrl } = await createAuthTestApp(testDb, {
      controllers: [JobsController],
      providers: [
        JobsService,
        HlsPlaylistsService,
        { provide: OUTPUT_STORAGE, useValue: outputs },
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
    const { accessToken } = await app.get(TokenService).issue(user.id);
    authorization = `Bearer ${accessToken}`;
  });

  const get = (path: string, auth: string | null = authorization) =>
    fetch(`${baseUrl}${path}`, {
      headers: auth ? { authorization: auth } : {},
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
      expect(body.job.steps).toHaveLength(9);
      expect(body.job.outputs.thumbnailUrl).toContain('thumbnail.jpg');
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
});
