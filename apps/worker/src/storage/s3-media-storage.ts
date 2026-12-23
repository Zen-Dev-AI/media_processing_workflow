import { createReadStream, createWriteStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  captionsKey,
  hlsRenditionPlaylistKey,
  hlsRenditionPrefix,
  sourceKey,
  uploadKey,
} from '@repo/contracts/uploads';
import { S3_CLIENT } from '../aws/s3.module.js';
import type { EnvConfig } from '../config/env.schema.js';
import {
  CAPTIONS_CONTENT_TYPE,
  type DownloadOptions,
  HLS_PLAYLIST_CONTENT_TYPE,
  HLS_SEGMENT_CONTENT_TYPE,
  type MediaStorage,
  SourceMissingError,
} from './media-storage.js';

/**
 * How long a signed read URL stays valid. Probe and thumbnail activities
 * time out after 2 minutes, well inside it. The URL can stop working
 * earlier: it is signed with the role's temporary credentials and lasts no
 * longer than they do (at least 5 minutes, as the SDK refreshes them before
 * then). Longer runs download the source instead (harden-for-growth D3).
 */
export const READ_URL_TTL_SECONDS = 5 * 60;

/** Segments stored at once for one rendition. */
const SEGMENT_UPLOAD_CONCURRENCY = 4;

const SEGMENT_FILE = /^segment_\d+\.ts$/;

/** Output keys: `jobs/<id>/outputs/...`, the prefix the API may read. */
const OUTPUT_KEY = /^jobs\/[^/]+\/outputs\/.+/;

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

  async downloadSource(
    jobId: string,
    path: string,
    options: DownloadOptions = {},
  ): Promise<void> {
    const { Body } = await this.s3.send(
      new GetObjectCommand({ Bucket: this.mediaBucket, Key: sourceKey(jobId) }),
      { abortSignal: options.signal },
    );
    if (!(Body instanceof Readable)) {
      throw new Error(`Job ${jobId}: the source has no readable body`);
    }
    const { onData } = options;
    if (onData) Body.on('data', (chunk: Buffer) => onData(chunk.length));
    // One GET streamed to disk. Unlike ffmpeg reading a URL, nothing is
    // requested again later, when credentials may have rotated.
    await pipeline(Body, createWriteStream(path), { signal: options.signal });
  }

  async putOutputFile(
    key: string,
    path: string,
    contentType: string,
  ): Promise<void> {
    assertOutputKey(key);
    // Upload switches to a multipart upload for files over one part (5 MiB).
    await new Upload({
      client: this.s3,
      params: {
        Bucket: this.mediaBucket,
        Key: key,
        Body: createReadStream(path),
        ContentType: contentType,
      },
    }).done();
  }

  async putOutputText(
    key: string,
    body: string,
    contentType: string,
  ): Promise<void> {
    assertOutputKey(key);
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.mediaBucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async putHlsRendition(
    jobId: string,
    rendition: string,
    dir: string,
  ): Promise<void> {
    const files = await readdir(dir);
    const segments = files.filter((name) => SEGMENT_FILE.test(name)).sort();
    if (!files.includes('index.m3u8') || segments.length === 0) {
      throw new Error(`HLS rendition ${rendition} is incomplete`);
    }
    const prefix = hlsRenditionPrefix(jobId, rendition);
    for (let i = 0; i < segments.length; i += SEGMENT_UPLOAD_CONCURRENCY) {
      await Promise.all(
        segments
          .slice(i, i + SEGMENT_UPLOAD_CONCURRENCY)
          .map((name) =>
            this.putOutputFile(
              `${prefix}${name}`,
              join(dir, name),
              HLS_SEGMENT_CONTENT_TYPE,
            ),
          ),
      );
    }
    await this.putOutputFile(
      hlsRenditionPlaylistKey(jobId, rendition),
      join(dir, 'index.m3u8'),
      HLS_PLAYLIST_CONTENT_TYPE,
    );
  }

  async storeCaptions(jobId: string, fromKey: string): Promise<void> {
    if (!fromKey.startsWith(`jobs/${jobId}/analysis/`)) {
      throw new Error(`Not an analysis file of job ${jobId}`);
    }
    await this.s3.send(
      new CopyObjectCommand({
        CopySource: `${this.mediaBucket}/${fromKey}`,
        Bucket: this.mediaBucket,
        Key: captionsKey(jobId),
        // The service's own type may not be one browsers accept for a track.
        MetadataDirective: 'REPLACE',
        ContentType: CAPTIONS_CONTENT_TYPE,
      }),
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

function assertOutputKey(key: string): void {
  if (!OUTPUT_KEY.test(key)) {
    throw new Error(`Not a job output key: ${key}`);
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
