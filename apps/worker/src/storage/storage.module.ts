import { Module } from '@nestjs/common';
import { S3Module } from '../aws/s3.module.js';
import { MEDIA_STORAGE } from './media-storage.js';
import { S3MediaStorage } from './s3-media-storage.js';

@Module({
  imports: [S3Module],
  providers: [{ provide: MEDIA_STORAGE, useClass: S3MediaStorage }],
  exports: [MEDIA_STORAGE],
})
export class StorageModule {}
