import { NotFound, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import {
  S3UploadStorage,
  UPLOAD_PERMISSION_TTL_SECONDS,
} from './s3-upload-storage.js';

// Signing a POST policy is local (no network), so the real SDK is used and
// the signed policy is decoded and checked.
describe('S3UploadStorage', () => {
  const jobId = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';
  const config = {
    get: vi.fn(() => 'ingest'),
  } as unknown as ConfigService<EnvConfig, true>;

  function createStorage(): { storage: S3UploadStorage; s3: S3Client } {
    const s3 = new S3Client({
      region: 'us-east-1',
      endpoint: 'http://localhost:4566',
      forcePathStyle: true,
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    });
    return { storage: new S3UploadStorage(s3, config), s3 };
  }

  describe('createUploadPost', () => {
    it('signs an upload limited to the key, type, filename and declared size', async () => {
      const before = Date.now();
      const post = await createStorage().storage.createUploadPost({
        jobId,
        filename: 'my clip ü.mp4',
        contentType: 'video/mp4',
        sizeBytes: 10_604,
      });

      expect(post.url).toBe('http://localhost:4566/ingest');
      expect(post.fields).toMatchObject({
        key: `uploads/${jobId}`,
        'Content-Type': 'video/mp4',
        'x-amz-meta-original-filename': 'my%20clip%20%C3%BC.mp4',
      });

      const policy = JSON.parse(
        Buffer.from(post.fields.Policy ?? '', 'base64').toString('utf8'),
      ) as { expiration: string; conditions: unknown[] };
      expect(policy.conditions).toEqual(
        expect.arrayContaining([
          { bucket: 'ingest' },
          { key: `uploads/${jobId}` },
          ['content-length-range', 1, 10_604],
          ['eq', '$Content-Type', 'video/mp4'],
          ['eq', '$x-amz-meta-original-filename', 'my%20clip%20%C3%BC.mp4'],
        ]),
      );

      const ttlMs = UPLOAD_PERMISSION_TTL_SECONDS * 1000;
      expect(post.expiresAt.getTime()).toBeGreaterThanOrEqual(before + ttlMs);
      expect(post.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + ttlMs);
      expect(
        Math.abs(
          new Date(policy.expiration).getTime() - post.expiresAt.getTime(),
        ),
      ).toBeLessThan(2_000);
    });
  });

  describe('headUpload', () => {
    it('returns size, content type and the decoded original filename', async () => {
      const { storage, s3 } = createStorage();
      vi.spyOn(s3, 'send').mockResolvedValueOnce({
        ContentLength: 10_604,
        ContentType: 'video/mp4',
        Metadata: { 'original-filename': 'my%20clip%20%C3%BC.mp4' },
      } as never);

      expect(await storage.headUpload(`uploads/${jobId}`)).toEqual({
        sizeBytes: 10_604,
        contentType: 'video/mp4',
        originalFilename: 'my clip ü.mp4',
      });
    });

    it('returns null when the object does not exist', async () => {
      const { storage, s3 } = createStorage();
      vi.spyOn(s3, 'send').mockRejectedValueOnce(
        new NotFound({
          $metadata: { httpStatusCode: 404 },
          message: 'NotFound',
        }),
      );

      expect(await storage.headUpload(`uploads/${jobId}`)).toBeNull();
    });

    it('rethrows other storage errors', async () => {
      const { storage, s3 } = createStorage();
      vi.spyOn(s3, 'send').mockRejectedValueOnce(
        new S3ServiceException({
          name: 'InternalError',
          $fault: 'server',
          $metadata: { httpStatusCode: 500 },
          message: 'We encountered an internal error',
        }),
      );

      await expect(storage.headUpload(`uploads/${jobId}`)).rejects.toThrow(
        'internal error',
      );
    });

    it('falls back to the key when the filename metadata is missing', async () => {
      const { storage, s3 } = createStorage();
      vi.spyOn(s3, 'send').mockResolvedValueOnce({
        ContentLength: 3,
        ContentType: 'video/mp4',
        Metadata: {},
      } as never);

      expect(await storage.headUpload(`uploads/${jobId}`)).toMatchObject({
        originalFilename: jobId,
      });
    });
  });
});
