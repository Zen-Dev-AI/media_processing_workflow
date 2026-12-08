import {
  CopyObjectCommand,
  DeleteObjectCommand,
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
