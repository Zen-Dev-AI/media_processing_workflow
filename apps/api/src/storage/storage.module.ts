import { Module } from '@nestjs/common';
import { AwsModule } from '../aws/aws.module.js';
import { S3UploadStorage } from './s3-upload-storage.js';
import { UPLOAD_STORAGE } from './upload-storage.js';

@Module({
  imports: [AwsModule],
  providers: [{ provide: UPLOAD_STORAGE, useClass: S3UploadStorage }],
  exports: [UPLOAD_STORAGE],
})
export class StorageModule {}
