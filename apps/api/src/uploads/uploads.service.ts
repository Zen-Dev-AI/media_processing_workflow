import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  CreateUploadRequest,
  CreateUploadResponse,
} from '@repo/contracts/uploads';
import {
  UPLOAD_STORAGE,
  type UploadStorage,
} from '../storage/upload-storage.js';

@Injectable()
export class UploadsService {
  constructor(
    @Inject(UPLOAD_STORAGE) private readonly storage: UploadStorage,
  ) {}

  /**
   * Reserves a job id and signs an upload for it. Nothing is recorded: the
   * job is created only when the upload finishes (design D5, D7).
   */
  async create(request: CreateUploadRequest): Promise<CreateUploadResponse> {
    const jobId = randomUUID();
    const post = await this.storage.createUploadPost({ jobId, ...request });
    return {
      jobId,
      upload: { url: post.url, fields: post.fields },
      expiresAt: post.expiresAt.toISOString(),
    };
  }
}
