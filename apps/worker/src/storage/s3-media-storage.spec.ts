import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type Server,
} from 'node:http';
import type { AddressInfo } from 'node:net';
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

// A real client and a local server, because what is tested is how bytes
// leave the process.
describe('S3MediaStorage uploads over HTTP', () => {
  const KEY = `jobs/${JOB_ID}/outputs/preview.mp4`;
  const MIB = 1024 * 1024;
  let dir: string;
  let server: Server | undefined;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 's3-media-storage-spec-'));
  });

  afterEach(async () => {
    server?.closeAllConnections();
    server?.close();
    await rm(dir, { recursive: true, force: true });
  });

  async function setup(bytes: number, onPut: RequestListener) {
    server = createServer((req, res) => {
      if (req.method === 'PUT') {
        onPut(req, res);
        return;
      }
      // Starting, finishing or aborting a multipart upload.
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end('<Result><UploadId>upload-1</UploadId></Result>');
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const s3 = new S3Client({
      region: 'us-east-1',
      endpoint: `http://127.0.0.1:${port}`,
      forcePathStyle: true,
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
      maxAttempts: 3,
    });
    const path = join(dir, 'preview.mp4');
    const content = randomBytes(bytes);
    await writeFile(path, content);
    return { storage: new S3MediaStorage(s3, config), path, content };
  }

  async function readBody(req: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  /**
   * The client must have dropped every connection. No response was sent, so
   * a request that was not cancelled would keep its connection open.
   */
  async function expectCutOff(requests: IncomingMessage[]): Promise<void> {
    await Promise.all(
      requests.map(async (req) => {
        const closed = new Promise((r) => req.socket.once('close', r));
        // A paused socket doesn't notice that the other side has gone.
        req.resume();
        await closed;
      }),
    );
  }

  it.each([
    ['one request', 2 * MIB],
    ['several parts', 12 * MIB],
  ])('reports bytes as they are sent, in %s', async (_how, size) => {
    const parts = new Map<number, Buffer>();
    const { storage, path, content } = await setup(size, (req, res) => {
      const url = new URL(req.url!, 'http://x');
      void readBody(req).then((body) => {
        parts.set(Number(url.searchParams.get('partNumber')), body);
        res.writeHead(200, { ETag: '"etag"' }).end();
      });
    });
    const sent: number[] = [];

    await storage.putOutputFile(KEY, path, 'video/mp4', {
      onData: (bytes) => sent.push(bytes),
    });

    expect(sent.length).toBeGreaterThan(10);
    expect(sent.reduce((a, b) => a + b, 0)).toBe(size);
    const stored = Buffer.concat(
      [...parts].sort(([a], [b]) => a - b).map(([, body]) => body),
    );
    expect(stored.equals(content)).toBe(true);
  });

  it('still retries a failed request, sending everything again', async () => {
    let requests = 0;
    let stored: Buffer | undefined;
    const { storage, path, content } = await setup(MIB, (req, res) => {
      void readBody(req).then((body) => {
        if (++requests === 1) {
          res.writeHead(503).end();
          return;
        }
        stored = body;
        res.writeHead(200, { ETag: '"etag"' }).end();
      });
    });

    await storage.putOutputFile(KEY, path, 'video/mp4', { onData: () => {} });

    expect(requests).toBe(2);
    expect(stored?.equals(content)).toBe(true);
  });

  it('reports nothing more once storage stops reading, and stops when cancelled', async () => {
    const stuck: IncomingMessage[] = [];
    const { storage, path } = await setup(40 * MIB, (req) => {
      req.pause();
      req.on('error', () => {});
      stuck.push(req);
    });
    const controller = new AbortController();
    let sent = 0;
    const upload = storage
      .putOutputFile(KEY, path, 'video/mp4', {
        onData: (bytes) => (sent += bytes),
        signal: controller.signal,
      })
      .catch((e: unknown) => e);

    await vi.waitFor(() => expect(stuck).toHaveLength(4), 5_000);
    await new Promise((r) => setTimeout(r, 500));
    const atStall = sent;
    await new Promise((r) => setTimeout(r, 500));
    expect(sent).toBe(atStall);
    expect(sent).toBeLessThan(20 * MIB);

    controller.abort();

    expect(await upload).toMatchObject({ name: 'AbortError' });
    await expectCutOff(stuck);
  }, 20_000);

  it('stops every segment of a rendition when cancelled', async () => {
    const stuck: IncomingMessage[] = [];
    const { storage } = await setup(1, (req) => {
      req.pause();
      req.on('error', () => {});
      stuck.push(req);
    });
    const hls = join(dir, 'hls');
    await mkdir(hls);
    await writeFile(join(hls, 'index.m3u8'), '#EXTM3U');
    for (let i = 0; i < 4; i++) {
      await writeFile(join(hls, `segment_0000${i}.ts`), randomBytes(4 * MIB));
    }
    const controller = new AbortController();
    const upload = storage
      .putHlsRendition(JOB_ID, '360p', hls, { signal: controller.signal })
      .catch((e: unknown) => e);
    await vi.waitFor(() => expect(stuck).toHaveLength(4), 5_000);

    controller.abort();

    expect(await upload).toMatchObject({ name: 'AbortError' });
    await expectCutOff(stuck);
  }, 20_000);

  it('sends nothing when already cancelled', async () => {
    let requests = 0;
    const { storage, path } = await setup(MIB, () => requests++);

    await expect(
      storage.putOutputFile(KEY, path, 'video/mp4', {
        signal: AbortSignal.abort(),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(requests).toBe(0);
  });
});
