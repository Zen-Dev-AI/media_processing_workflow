import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sourceKey, uploadKey } from '@repo/contracts/uploads';
import { S3_CLIENT } from '../aws/s3.module.js';
import type { EnvConfig } from '../config/env.schema.js';
import { type MediaStorage, SourceMissingError } from './media-storage.js';

/** How long a signed read URL for ffprobe stays valid. */
export const READ_URL_TTL_SECONDS = 5 * 60;

/** S3 implementation of MediaStorage (design D8). */
@Injectable()
export class S3MediaStorage implements MediaStorage {
  private readonly logger = new Logger(S3MediaStorage.name);
  private readonly ingestBucket: string;
  private readonly mediaBucket: string;

  constructor(
    @Inject(S3_CLIENT) private readonly s3: S3Client,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.ingestBucket = config.get('INGEST_BUCKET', { infer: true });
    this.mediaBucket = config.get('MEDIA_BUCKET', { infer: true });
  }

  async promoteSource(jobId: string): Promise<void> {
    const from = uploadKey(jobId);
    const to = sourceKey(jobId);
    try {
      // One CopyObject handles up to 5 GB, well above MAX_UPLOAD_BYTES.
      await this.s3.send(
        new CopyObjectCommand({
          CopySource: `${this.ingestBucket}/${from}`,
          Bucket: this.mediaBucket,
          Key: to,
        }),
      );
    } catch (err) {
      if (!isNotFound(err)) {
        throw err;
      }
      // The upload is gone. A retry after a copy and delete that already
      // succeeded finds the source in place; otherwise the file is lost.
      if (await this.exists(this.mediaBucket, to)) {
        this.logger.log(`Job ${jobId}: source already promoted`);
        return;
      }
      throw new SourceMissingError();
    }
    // Deleting a key that no longer exists also succeeds.
    await this.s3.send(
      new DeleteObjectCommand({ Bucket: this.ingestBucket, Key: from }),
    );
    this.logger.log(`Job ${jobId}: promoted upload to ${to}`);
  }

  createReadUrl(jobId: string): Promise<string> {
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({ Bucket: this.mediaBucket, Key: sourceKey(jobId) }),
      { expiresIn: READ_URL_TTL_SECONDS },
    );
  }

  private async exists(bucket: string, key: string): Promise<boolean> {
    try {
      await this.s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      return true;
    } catch (err) {
      if (isNotFound(err)) {
        return false;
      }
      throw err;
    }
  }
}

/** S3 reports a missing key as `NoSuchKey` or `NotFound`, always HTTP 404. */
function isNotFound(err: unknown): boolean {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    e?.name === 'NoSuchKey' ||
    e?.name === 'NotFound' ||
    e?.$metadata?.httpStatusCode === 404
  );
}
