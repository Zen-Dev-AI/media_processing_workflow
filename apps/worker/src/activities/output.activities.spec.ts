import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MediaMetadata } from '@repo/contracts/uploads';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { ApplicationFailure } from '@temporalio/common';
import { MockActivityEnvironment } from '@temporalio/testing';
import { vi } from 'vitest';
import {
  UNACCEPTED_FORMAT_MESSAGE,
  UnsupportedMediaError,
} from '../probe/media-probe.js';
import { StepRecorder } from '../steps/step-recorder.js';
import type {
  MediaStorage,
  TransferOptions,
} from '../storage/media-storage.js';
import {
  type MediaTranscoder,
  MediaToolsMissingError,
  TRANSCODE_FAILED_MESSAGE,
} from '../transcode/media-transcoder.js';
import { getSteps, insertJob, insertSteps } from './job.factory.js';
import {
  masterPlaylist,
  OutputActivities,
  STORE_FAILED_MESSAGE,
  THUMBNAIL_HEARTBEAT_INTERVAL_MS,
} from './output.activities.js';
import { WORK_ROOT } from './work-dir.js';

const JOB_ID = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';
const READ_URL =
  'https://media.s3.amazonaws.com/jobs/x/source?X-Amz-Signature=s';
const JOB_WORK_DIR = join(WORK_ROOT, JOB_ID);

const VIDEO_1080: MediaMetadata = {
  container: { formatName: 'mov,mp4', durationSeconds: 20, bitRate: 5_000_000 },
  video: { codec: 'h264', width: 1920, height: 1080, frameRate: 25 },
  audio: { codec: 'aac', channels: 2, sampleRate: 48_000 },
};
const AUDIO: MediaMetadata = {
  ...VIDEO_1080,
  video: null,
};

let testDb: TestDb;

beforeAll(async () => {
  testDb = await createTestDb();
});

afterAll(async () => {
  await testDb.close();
});

beforeEach(async () => {
  await testDb.reset();
  await insertJob(testDb.db, 'running', { id: JOB_ID });
  await insertSteps(testDb.db, JOB_ID);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A transcoder that writes small files instead of running FFmpeg. */
function fakeTranscoder() {
  return {
    thumbnail: vi.fn(async (_url: string, out: string) => {
      await writeFile(out, 'jpeg');
    }),
    preview: vi.fn(
      async (
        _url: string,
        out: string,
        _m: MediaMetadata,
        opts?: { onProgress?: (p: number | null) => void },
      ) => {
        opts?.onProgress?.(10);
        await writeFile(out, 'mp4');
        opts?.onProgress?.(100);
      },
    ),
    hlsRendition: vi.fn(
      async (
        _url: string,
        dir: string,
        _r: unknown,
        _m: MediaMetadata,
        opts?: { onProgress?: (p: number | null) => void },
      ) => {
        await writeFile(join(dir, 'segment_00000.ts'), 'ts');
        await writeFile(join(dir, 'index.m3u8'), '#EXTM3U');
        opts?.onProgress?.(100);
      },
    ),
  } satisfies MediaTranscoder;
}

function fakeStorage() {
  return {
    promoteSource: vi.fn(async () => {}),
    createReadUrl: vi.fn(async () => READ_URL),
    downloadSource: vi.fn(
      async (
        _job: string,
        path: string,
        _opts?: { onData?: (bytes: number) => void },
      ) => {
        await writeFile(path, 'source bytes');
      },
    ),
    putOutputFile: vi.fn(
      async (
        _key: string,
        _path: string,
        _type: string,
        _opts?: TransferOptions,
      ) => {},
    ),
    putOutputText: vi.fn(async () => {}),
    storeCaptions: vi.fn(async () => {}),
    putHlsRendition: vi.fn(
      async (
        _job: string,
        _r: string,
        dir: string,
        _opts?: TransferOptions,
      ) => {
        // The folder is still there while it is being stored.
        expect((await readdir(dir)).sort()).toEqual([
          'index.m3u8',
          'segment_00000.ts',
        ]);
      },
    ),
  } satisfies MediaStorage;
}

function setup(attempt = 1) {
  const transcoder = fakeTranscoder();
  const storage = fakeStorage();
  const recorder = new StepRecorder(testDb.db);
  const activities = new OutputActivities(storage, transcoder, recorder);
  const env = new MockActivityEnvironment({ attempt });
  const heartbeats: unknown[] = [];
  env.on('heartbeat', (d: unknown) => heartbeats.push(d));
  const run = <T>(call: () => Promise<T>) => env.run(call);
  return { transcoder, storage, recorder, activities, run, heartbeats };
}

async function step(name: string) {
  return (await getSteps(testDb.db, JOB_ID)).find((s) => s.name === name)!;
}

/** Attempt folders of the job; none once its folder is gone. */
async function workDirs(): Promise<string[]> {
  return readdir(JOB_WORK_DIR).catch(() => []);
}

describe('OutputActivities', () => {
  it('createThumbnail stores a JPEG under the thumbnail key', async () => {
    const { activities, run, storage, transcoder } = setup();

    await run(() => activities.createThumbnail(JOB_ID, VIDEO_1080));

    expect(transcoder.thumbnail).toHaveBeenCalledWith(
      READ_URL,
      expect.stringMatching(/thumbnail-1[\\/]thumbnail\.jpg$/),
      VIDEO_1080,
      expect.anything(),
    );
    expect(storage.putOutputFile).toHaveBeenCalledWith(
      `jobs/${JOB_ID}/outputs/thumbnail.jpg`,
      expect.any(String),
      'image/jpeg',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(await step('thumbnail')).toMatchObject({ status: 'succeeded' });
    expect(await workDirs()).toEqual([]);
  });

  it('createThumbnail heartbeats on a timer until it is done', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { activities, run, transcoder, heartbeats } = setup();
    transcoder.thumbnail.mockImplementation(async (_url, out) => {
      vi.advanceTimersByTime(2 * THUMBNAIL_HEARTBEAT_INTERVAL_MS);
      await writeFile(out, 'jpeg');
    });

    await run(() => activities.createThumbnail(JOB_ID, VIDEO_1080));

    expect(heartbeats).toHaveLength(2);
    vi.advanceTimersByTime(2 * THUMBNAIL_HEARTBEAT_INTERVAL_MS);
    expect(heartbeats).toHaveLength(2);
  });

  it('createPreview stores video/mp4 for video, heartbeats, and ends at 100', async () => {
    const { activities, run, storage, heartbeats } = setup();

    await run(() => activities.createPreview(JOB_ID, VIDEO_1080));

    expect(storage.putOutputFile).toHaveBeenCalledWith(
      `jobs/${JOB_ID}/outputs/preview.mp4`,
      expect.any(String),
      'video/mp4',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(heartbeats).toEqual([10, 100]);
    expect(await step('preview')).toMatchObject({
      status: 'succeeded',
      progress: 100,
    });
  });

  it('createPreview stores audio/mp4 for audio-only sources', async () => {
    const { activities, run, storage } = setup();

    await run(() => activities.createPreview(JOB_ID, AUDIO));

    expect(storage.putOutputFile).toHaveBeenCalledWith(
      `jobs/${JOB_ID}/outputs/preview.mp4`,
      expect.any(String),
      'audio/mp4',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('throttles heartbeats and progress writes while transcoding', async () => {
    const { activities, run, transcoder, heartbeats } = setup();
    let now = 9_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const recorded: (number | null)[] = [];
    transcoder.preview.mockImplementation(async (_u, out, _m, opts) => {
      // 0 s: 5%, 0.5 s: 10%, 1 s: 20%, 2.5 s: 30%, then done.
      for (const [t, p] of [
        [10_000, 5],
        [10_500, 10],
        [11_000, 20],
        [12_500, 30],
      ] as const) {
        now = t;
        opts?.onProgress?.(p);
        await new Promise((r) => setTimeout(r, 5));
        recorded.push((await step('preview')).progress);
      }
      await writeFile(out, 'mp4');
      opts?.onProgress?.(100);
    });

    await run(() => activities.createPreview(JOB_ID, VIDEO_1080));

    // Heartbeats at most once a second (10% at 0.5 s is dropped), plus 100.
    expect(heartbeats).toEqual([5, 20, 30, 100]);
    // Progress written at most every 2 s: 5% at 0 s, then 30% at 2.5 s.
    expect(recorded).toEqual([5, 5, 5, 30]);
    expect((await step('preview')).progress).toBe(100);
  });

  it('createPreview transcodes a downloaded copy of the source, not a URL', async () => {
    const { activities, run, storage, transcoder } = setup();
    let source = '';
    transcoder.preview.mockImplementation(async (file, out) => {
      source = await readFile(file, 'utf8');
      await writeFile(out, 'mp4');
    });

    await run(() => activities.createPreview(JOB_ID, VIDEO_1080));

    expect(storage.downloadSource).toHaveBeenCalledWith(
      JOB_ID,
      expect.stringMatching(/preview-1[\\/]source$/),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(transcoder.preview).toHaveBeenCalledWith(
      expect.stringMatching(/preview-1[\\/]source$/),
      expect.any(String),
      VIDEO_1080,
      expect.anything(),
    );
    expect(source).toBe('source bytes');
    expect(storage.createReadUrl).not.toHaveBeenCalled();
    expect(await workDirs()).toEqual([]);
  });

  it('heartbeats while the source downloads, at most once a second', async () => {
    const { activities, run, storage, heartbeats } = setup();
    let now = 10_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    storage.downloadSource.mockImplementation(async (_job, path, opts) => {
      for (const t of [10_000, 10_400, 11_000, 11_500]) {
        now = t;
        opts?.onData?.(1024);
      }
      await writeFile(path, 'source bytes');
    });

    await run(() => activities.createPreview(JOB_ID, VIDEO_1080));

    // Two while downloading (0 s and 1 s). The transcode's 10% follows within
    // a second of the last one, so only its 100% is sent.
    expect(heartbeats).toEqual([undefined, undefined, 100]);
  });

  /** A clock the test moves; heartbeats are limited by Date.now(). */
  function clock() {
    let now = 10_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    return { advance: (ms: number) => (now += ms) };
  }

  it('heartbeats while transcoding a file with no known duration', async () => {
    const { activities, run, transcoder, heartbeats } = setup();
    const { advance } = clock();
    transcoder.preview.mockImplementation(async (_u, out, _m, opts) => {
      for (let i = 0; i < 3; i++) {
        opts?.onProgress?.(null);
        advance(30_000);
      }
      await writeFile(out, 'mp4');
    });

    await run(() =>
      activities.createPreview(JOB_ID, {
        ...VIDEO_1080,
        container: { ...VIDEO_1080.container, durationSeconds: null },
      }),
    );

    expect(heartbeats).toHaveLength(3);
  });

  it.each([
    [
      'createPreview',
      (a: OutputActivities) => a.createPreview(JOB_ID, VIDEO_1080),
      'putOutputFile',
    ],
    [
      'createHlsRendition',
      (a: OutputActivities) => a.createHlsRendition(JOB_ID, '360p', VIDEO_1080),
      'putHlsRendition',
    ],
  ] as const)(
    '%s heartbeats while a slow upload sends bytes, at most once a second',
    async (_name, call, method) => {
      const { activities, run, storage, heartbeats } = setup();
      const { advance } = clock();
      let before = 0;
      storage[method].mockImplementation(
        async (_a: string, _b: string, _c: string, opts?: TransferOptions) => {
          advance(5_000);
          before = heartbeats.length;
          for (const wait of [0, 400, 600, 30_000]) {
            advance(wait);
            opts?.onData?.(65_536);
          }
        },
      );

      await run(() => call(activities));

      // At 0 s, 1 s and 31 s, still carrying the transcode's 100%.
      expect(heartbeats.slice(before)).toEqual([100, 100, 100]);
    },
  );

  it('fails a source in a refused format for good', async () => {
    const { activities, run, transcoder } = setup();
    transcoder.preview.mockRejectedValue(
      new UnsupportedMediaError(UNACCEPTED_FORMAT_MESSAGE),
    );

    const err = await run(() =>
      activities.createPreview(JOB_ID, VIDEO_1080),
    ).catch((e: unknown) => e);

    expect(err).toMatchObject({
      type: 'UnsupportedMedia',
      message: UNACCEPTED_FORMAT_MESSAGE,
      nonRetryable: true,
    });
  });

  it('fails the attempt with the short transcode message when the download fails', async () => {
    const { activities, run, storage, transcoder } = setup();
    storage.downloadSource.mockRejectedValue(
      new Error('NoSuchKey: media/jobs/x/source'),
    );

    await expect(
      run(() => activities.createPreview(JOB_ID, VIDEO_1080)),
    ).rejects.toThrow(TRANSCODE_FAILED_MESSAGE);

    expect(transcoder.preview).not.toHaveBeenCalled();
    expect(await step('preview')).toMatchObject({
      status: 'running',
      errorMessage: TRANSCODE_FAILED_MESSAGE,
    });
    expect(await workDirs()).toEqual([]);
  });

  it('createHlsRendition stores the rendition folder and records progress', async () => {
    const { activities, run, storage, transcoder } = setup();

    await run(() => activities.createHlsRendition(JOB_ID, '720p', VIDEO_1080));

    expect(transcoder.hlsRendition).toHaveBeenCalledWith(
      expect.stringMatching(/hls_720p-1[\\/]source$/),
      expect.stringMatching(/hls_720p-1[\\/]hls$/),
      expect.objectContaining({ name: '720p', height: 720 }),
      VIDEO_1080,
      expect.anything(),
    );
    expect(storage.putHlsRendition).toHaveBeenCalledWith(
      JOB_ID,
      '720p',
      expect.stringMatching(/hls_720p-1[\\/]hls$/),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(await step('hls_720p')).toMatchObject({
      status: 'succeeded',
      progress: 100,
    });
    expect(await workDirs()).toEqual([]);
  });

  it('removes the temp folder and records the error when a transcode fails', async () => {
    const { activities, run, transcoder, storage } = setup(2);
    transcoder.hlsRendition.mockRejectedValue(
      new Error(TRANSCODE_FAILED_MESSAGE),
    );

    await expect(
      run(() => activities.createHlsRendition(JOB_ID, '360p', VIDEO_1080)),
    ).rejects.toThrow(TRANSCODE_FAILED_MESSAGE);

    expect(storage.putHlsRendition).not.toHaveBeenCalled();
    expect(await step('hls_360p')).toMatchObject({
      status: 'running',
      attempt: 2,
      errorMessage: TRANSCODE_FAILED_MESSAGE,
    });
    expect(await workDirs()).toEqual([]);
  });

  it('records a short message when storing fails, keeping S3 details out', async () => {
    const { activities, run, storage } = setup();
    storage.putOutputFile.mockRejectedValue(
      new Error('AccessDenied: arn:aws:s3:::media/jobs/x'),
    );

    await expect(
      run(() => activities.createThumbnail(JOB_ID, VIDEO_1080)),
    ).rejects.toThrow(STORE_FAILED_MESSAGE);

    expect((await step('thumbnail')).errorMessage).toBe(STORE_FAILED_MESSAGE);
    expect(await workDirs()).toEqual([]);
  });

  it('fails a missing FFmpeg as MediaToolsMissing, without retries', async () => {
    const { activities, run, transcoder } = setup();
    transcoder.preview.mockRejectedValue(new MediaToolsMissingError());

    const err = await run(() =>
      activities.createPreview(JOB_ID, VIDEO_1080),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApplicationFailure);
    expect(err).toMatchObject({
      type: 'MediaToolsMissing',
      nonRetryable: true,
    });
  });

  it('writeHlsPlaylist stores the master playlist of the renditions made', async () => {
    const { activities, run, storage } = setup();

    await run(() =>
      activities.writeHlsPlaylist(JOB_ID, ['360p', '720p'], VIDEO_1080),
    );

    expect(storage.putOutputText).toHaveBeenCalledWith(
      `jobs/${JOB_ID}/outputs/hls/master.m3u8`,
      masterPlaylist(['360p', '720p'], VIDEO_1080),
      'application/vnd.apple.mpegurl',
    );
    expect(await step('hls_playlist')).toMatchObject({ status: 'succeeded' });
  });
});

describe('masterPlaylist', () => {
  it('lists 360p and 720p with bandwidth and resolution, smallest first', () => {
    expect(masterPlaylist(['720p', '360p'], VIDEO_1080)).toBe(
      [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-STREAM-INF:BANDWIDTH=928000,RESOLUTION=640x360',
        '360p/index.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=2928000,RESOLUTION=1280x720',
        '720p/index.m3u8',
        '',
      ].join('\n'),
    );
  });

  it('refuses an empty list', () => {
    expect(() => masterPlaylist([], VIDEO_1080)).toThrow(
      'No HLS rendition to list',
    );
  });
});
