import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env.schema.js';
import { IngestionService } from './ingestion.service.js';
import {
  UPLOAD_EVENT_SOURCE,
  type UploadEventSource,
} from './upload-event-source.js';

/**
 * Connects the upload event source to IngestionService for the lifetime of
 * the app. It stops in onModuleDestroy, before the database, Temporal and AWS
 * connections close in onApplicationShutdown.
 */
@Injectable()
export class IngestionConsumer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  constructor(
    @Inject(UPLOAD_EVENT_SOURCE) private readonly source: UploadEventSource,
    private readonly ingestion: IngestionService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('INGESTION_ENABLED', { infer: true })) {
      return;
    }
    this.source.start((body, receiveCount) =>
      this.ingestion.handleMessage(body, receiveCount),
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.source.stop();
  }
}
