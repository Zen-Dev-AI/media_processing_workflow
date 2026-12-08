import { HeadObjectCommand, NotFound, S3Client } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { uploadKey } from '@repo/contracts/uploads';
import { S3_CLIENT } from '../aws/aws.module.js';
import type { EnvConfig } from '../config/env.schema.js';
import type {
  UploadedObject,
  UploadPost,
  UploadPostInput,
  UploadStorage,
} from './upload-storage.js';

/** How long an upload permission stays valid. */
export const UPLOAD_PERMISSION_TTL_SECONDS = 15 * 60;

/** Object metadata key (sent as `x-amz-meta-original-filename`). */
const FILENAME_METADATA_KEY = 'original-filename';

/**
 * S3 implementation of UploadStorage, for LocalStack and AWS alike
 * (design D3, D5).
 */
@Injectable()
export class S3UploadStorage implements UploadStorage {
  private readonly bucket: string;

  constructor(
    @Inject(S3_CLIENT) private readonly s3: S3Client,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.bucket = config.get('INGEST_BUCKET', { infer: true });
  }

  async createUploadPost(input: UploadPostInput): Promise<UploadPost> {
    // S3 metadata must be ASCII, so the filename travels URL-encoded.
    const encodedFilename = encodeURIComponent(input.filename);
    const expiresAt = new Date(
      Date.now() + UPLOAD_PERMISSION_TTL_SECONDS * 1000,
    );
    const { url, fields } = await createPresignedPost(this.s3, {
      Bucket: this.bucket,
      Key: uploadKey(input.jobId),
      Fields: {
        'Content-Type': input.contentType,
        [`x-amz-meta-${FILENAME_METADATA_KEY}`]: encodedFilename,
      },
      // Storage itself enforces these. The size is capped at what the client
      // declared, so it cannot declare a small file and send a large one.
      Conditions: [
        ['content-length-range', 1, input.sizeBytes],
        ['eq', '$Content-Type', input.contentType],
        ['eq', `$x-amz-meta-${FILENAME_METADATA_KEY}`, encodedFilename],
      ],
      Expires: UPLOAD_PERMISSION_TTL_SECONDS,
    });
    return { url, fields, expiresAt };
  }

  async headUpload(key: string): Promise<UploadedObject | null> {
    try {
      const head = await this.s3.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        sizeBytes: head.ContentLength ?? 0,
        contentType: head.ContentType ?? 'application/octet-stream',
        originalFilename: decodeFilename(
          head.Metadata?.[FILENAME_METADATA_KEY],
          key,
        ),
      };
    } catch (err) {
      if (err instanceof NotFound || isNotFoundStatus(err)) {
        return null;
      }
      throw err;
    }
  }
}

function decodeFilename(encoded: string | undefined, key: string): string {
  if (!encoded) {
    return key.slice(key.lastIndexOf('/') + 1);
  }
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

function isNotFoundStatus(err: unknown): boolean {
  const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata
    ?.httpStatusCode;
  return status === 404;
}
