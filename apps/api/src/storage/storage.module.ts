import { Module } from '@nestjs/common';
import { AwsModule } from '../aws/aws.module.js';
import { OUTPUT_STORAGE } from './output-storage.js';
import { S3OutputStorage } from './s3-output-storage.js';
import { S3UploadStorage } from './s3-upload-storage.js';
import { UPLOAD_STORAGE } from './upload-storage.js';

@Module({
  imports: [AwsModule],
  providers: [
    { provide: UPLOAD_STORAGE, useClass: S3UploadStorage },
    { provide: OUTPUT_STORAGE, useClass: S3OutputStorage },
  ],
  exports: [UPLOAD_STORAGE, OUTPUT_STORAGE],
})
export class StorageModule {}
