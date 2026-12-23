import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  CopyObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NoSuchKey,
  NotFound,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import { SOURCE_MISSING_MESSAGE, SourceMissingError } from './media-storage.js';
import { READ_URL_TTL_SECONDS, S3MediaStorage } from './s3-media-storage.js';

const JOB_ID = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';
const UPLOAD_KEY = `uploads/${JOB_ID}`;
const SOURCE_KEY = `jobs/${JOB_ID}/source`;

const BUCKETS: Record<string, string> = {
  INGEST_BUCKET: 'ingest',
  MEDIA_BUCKET: 'media',
};
const config = {
  get: (key: string) => BUCKETS[key],
} as unknown as ConfigService<EnvConfig, true>;

const noSuchKey = () =>
  new NoSuchKey({ message: 'missing', $metadata: { httpStatusCode: 404 } });
const notFound = () =>
  new NotFound({ message: 'missing', $metadata: { httpStatusCode: 404 } });

type Handler = (command: unknown) => unknown;

/**
 * A real S3Client whose `send` is replaced, so commands are built by the SDK
 * but never leave the process. `handle` answers each command by its class.
 */
function createStorage(handle: Handler = () => ({})): {
  storage: S3MediaStorage;
  sent: unknown[];
} {
  const s3 = new S3Client({
    region: 'us-east-1',
    endpoint: 'http://localhost:4566',
    forcePathStyle: true,
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
  });
  const sent: unknown[] = [];
  vi.spyOn(s3, 'send').mockImplementation((async (command: unknown) => {
    sent.push(command);
    return handle(command);
  }) as never);
  return { storage: new S3MediaStorage(s3, config), sent };
}

describe('S3MediaStorage.promoteSource', () => {
  it('copies the upload to the source key, then deletes the upload', async () => {
    const { storage, sent } = createStorage();

    await storage.promoteSource(JOB_ID);

    expect(sent).toHaveLength(2);
    const [copy, del] = sent;
    expect(copy).toBeInstanceOf(CopyObjectCommand);
    expect((copy as CopyObjectCommand).input).toEqual({
      CopySource: `ingest/${UPLOAD_KEY}`,
      Bucket: 'media',
      Key: SOURCE_KEY,
    });
    expect(del).toBeInstanceOf(DeleteObjectCommand);
    expect((del as DeleteObjectCommand).input).toEqual({
      Bucket: 'ingest',
      Key: UPLOAD_KEY,
    });
  });

  it('succeeds without copying when the source was already promoted (retry)', async () => {
    const { storage, sent } = createStorage((command) => {
      if (command instanceof CopyObjectCommand) throw noSuchKey();
      return {}; // HEAD on the source finds it
    });

    await storage.promoteSource(JOB_ID);

    expect(sent.map((c) => c?.constructor)).toEqual([
      CopyObjectCommand,
      HeadObjectCommand,
    ]);
    expect((sent[1] as HeadObjectCommand).input).toEqual({
      Bucket: 'media',
      Key: SOURCE_KEY,
    });
  });

  it('throws SourceMissing when neither the upload nor the source exists', async () => {
    const { storage, sent } = createStorage((command) => {
      if (command instanceof CopyObjectCommand) throw noSuchKey();
      throw notFound();
    });

    const err = await storage.promoteSource(JOB_ID).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(SourceMissingError);
    expect(err).toMatchObject({
      name: 'SourceMissing',
      message: SOURCE_MISSING_MESSAGE,
    });
    expect(sent.some((c) => c instanceof DeleteObjectCommand)).toBe(false);
  });

  it('rethrows other storage errors so the activity is retried', async () => {
    const outage = new S3ServiceException({
      name: 'InternalError',
      $fault: 'server',
      $metadata: { httpStatusCode: 500 },
    });
    const { storage } = createStorage(() => {
      throw outage;
    });

    await expect(storage.promoteSource(JOB_ID)).rejects.toBe(outage);
  });
});

describe('S3MediaStorage.createReadUrl', () => {
  it('signs a short-lived GET for the source key in the media bucket', async () => {
    const { storage } = createStorage();

    const url = new URL(await storage.createReadUrl(JOB_ID));

    expect(`${url.origin}${url.pathname}`).toBe(
      `http://localhost:4566/media/${SOURCE_KEY}`,
    );
    expect(url.searchParams.get('X-Amz-Expires')).toBe(
      String(READ_URL_TTL_SECONDS),
    );
    expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
  });
});

describe('S3MediaStorage.downloadSource', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 's3-media-storage-spec-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('streams the source key of the media bucket to the file, reporting each chunk', async () => {
    const { storage, sent } = createStorage(() => ({
      Body: Readable.from([Buffer.from('abc'), Buffer.from('de')]),
    }));
    const file = join(dir, 'source');
    const chunks: number[] = [];

    await storage.downloadSource(JOB_ID, file, {
      onData: (bytes) => chunks.push(bytes),
    });

    expect(await readFile(file, 'utf8')).toBe('abcde');
    expect(chunks).toEqual([3, 2]);
    const [get] = sent as GetObjectCommand[];
    expect(get).toBeInstanceOf(GetObjectCommand);
    expect(get?.input).toEqual({ Bucket: 'media', Key: SOURCE_KEY });
  });

  it('rethrows a missing source so the activity is retried', async () => {
    const { storage } = createStorage(() => {
      throw noSuchKey();
    });

    await expect(
      storage.downloadSource(JOB_ID, join(dir, 'source')),
    ).rejects.toBeInstanceOf(NoSuchKey);
  });

  it('stops when the signal aborts mid-download', async () => {
    const controller = new AbortController();
    const { storage } = createStorage(() => ({
      Body: new Readable({
        read() {
          this.push(Buffer.from('x'));
          controller.abort();
        },
      }),
    }));

    await expect(
      storage.downloadSource(JOB_ID, join(dir, 'source'), {
        signal: controller.signal,
      }),
    ).rejects.toThrow(/abort/i);
  });
});

describe('S3MediaStorage outputs', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 's3-media-storage-spec-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** The (key, content type) of every PutObject sent, in order. */
  function puts(sent: unknown[]): [string, string][] {
    return sent
      .filter((c): c is PutObjectCommand => c instanceof PutObjectCommand)
      .map((c) => [c.input.Key!, c.input.ContentType!]);
  }

  it('stores a file under the output key with its content type', async () => {
    const { storage, sent } = createStorage();
    const path = join(dir, 'thumbnail.jpg');
    await writeFile(path, 'jpeg bytes');

    await storage.putOutputFile(
      `jobs/${JOB_ID}/outputs/thumbnail.jpg`,
      path,
      'image/jpeg',
    );

    expect(puts(sent)).toEqual([
      [`jobs/${JOB_ID}/outputs/thumbnail.jpg`, 'image/jpeg'],
    ]);
    expect((sent[0] as PutObjectCommand).input.Bucket).toBe('media');
  });

  it('stores text, such as the master playlist', async () => {
    const { storage, sent } = createStorage();

    await storage.putOutputText(
      `jobs/${JOB_ID}/outputs/hls/master.m3u8`,
      '#EXTM3U',
      'application/vnd.apple.mpegurl',
    );

    expect((sent[0] as PutObjectCommand).input).toMatchObject({
      Bucket: 'media',
      Key: `jobs/${JOB_ID}/outputs/hls/master.m3u8`,
      Body: '#EXTM3U',
      ContentType: 'application/vnd.apple.mpegurl',
    });
  });

  it.each([`jobs/${JOB_ID}/source`, `uploads/${JOB_ID}`, 'jobs/x/outputs/'])(
    'refuses a key outside outputs/: %s',
    async (key) => {
      const { storage, sent } = createStorage();

      await expect(
        storage.putOutputText(key, 'x', 'text/plain'),
      ).rejects.toThrow('Not a job output key');
      expect(sent).toEqual([]);
    },
  );

  it('stores an HLS rendition: every segment, then its playlist last', async () => {
    const { storage, sent } = createStorage();
    for (let i = 0; i < 6; i++) {
      await writeFile(join(dir, `segment_0000${i}.ts`), `segment ${i}`);
    }
    await writeFile(join(dir, 'index.m3u8'), '#EXTM3U');

    await storage.putHlsRendition(JOB_ID, '360p', dir);

    const stored = puts(sent);
    const prefix = `jobs/${JOB_ID}/outputs/hls/360p/`;
    expect(stored).toHaveLength(7);
    expect(stored.at(-1)).toEqual([
      `${prefix}index.m3u8`,
      'application/vnd.apple.mpegurl',
    ]);
    expect(stored.slice(0, -1).sort(([a], [b]) => a.localeCompare(b))).toEqual(
      [0, 1, 2, 3, 4, 5].map((i) => [
        `${prefix}segment_0000${i}.ts`,
        'video/mp2t',
      ]),
    );
  });

  it('copies an analysis file to the captions output, as WebVTT', async () => {
    const { storage, sent } = createStorage();

    await storage.storeCaptions(
      JOB_ID,
      `jobs/${JOB_ID}/analysis/transcribe/x.vtt`,
    );

    expect((sent[0] as CopyObjectCommand).input).toEqual({
      CopySource: `media/jobs/${JOB_ID}/analysis/transcribe/x.vtt`,
      Bucket: 'media',
      Key: `jobs/${JOB_ID}/outputs/captions.vtt`,
      MetadataDirective: 'REPLACE',
      ContentType: 'text/vtt; charset=utf-8',
    });
  });

  it("refuses captions from outside the job's analysis files", async () => {
    const { storage, sent } = createStorage();

    await expect(
      storage.storeCaptions(JOB_ID, 'jobs/other/analysis/x.vtt'),
    ).rejects.toThrow('Not an analysis file');
    expect(sent).toEqual([]);
  });

  it('refuses a rendition folder without segments or playlist', async () => {
    const { storage, sent } = createStorage();
    await writeFile(join(dir, 'index.m3u8'), '#EXTM3U');

    await expect(storage.putHlsRendition(JOB_ID, '360p', dir)).rejects.toThrow(
      'HLS rendition 360p is incomplete',
    );
    expect(sent).toEqual([]);
  });
});
