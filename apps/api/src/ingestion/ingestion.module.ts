import { Module } from '@nestjs/common';
import { AwsModule } from '../aws/aws.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { IngestionConsumer } from './ingestion.consumer.js';
import { IngestionService } from './ingestion.service.js';
import { SqsUploadEventSource } from './sqs-upload-event-source.js';
import { UPLOAD_EVENT_SOURCE } from './upload-event-source.js';

/** Consumes upload-finished events and turns them into jobs (design D6, D7). */
@Module({
  imports: [AwsModule, JobsModule, StorageModule],
  providers: [
    IngestionService,
    IngestionConsumer,
    { provide: UPLOAD_EVENT_SOURCE, useClass: SqsUploadEventSource },
  ],
})
export class IngestionModule {}
