import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3_CLIENT } from '../aws/aws.module.js';
import type { EnvConfig } from '../config/env.schema.js';
import type { OutputStorage } from './output-storage.js';

/** Only job outputs are ever signed or read; ApiRole allows no other key. */
const OUTPUT_KEY = /^jobs\/[^/]+\/outputs\/.+$/;

/** S3 implementation of OutputStorage (add-processing-pipeline design D7). */
@Injectable()
export class S3OutputStorage implements OutputStorage {
  private readonly bucket: string;

  constructor(
    @Inject(S3_CLIENT) private readonly s3: S3Client,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.bucket = config.get('MEDIA_BUCKET', { infer: true });
  }

  async signReadUrl(key: string, ttlSeconds: number): Promise<string> {
    return getSignedUrl(this.s3, this.get(key), { expiresIn: ttlSeconds });
  }

  async readText(key: string): Promise<string> {
    const object = await this.s3.send(this.get(key));
    if (!object.Body) {
      throw new Error(`Output ${key} has no body`);
    }
    return object.Body.transformToString('utf-8');
  }

  private get(key: string): GetObjectCommand {
    if (!OUTPUT_KEY.test(key)) {
      throw new Error(`Not a job output key: ${key}`);
    }
    return new GetObjectCommand({ Bucket: this.bucket, Key: key });
  }
}
