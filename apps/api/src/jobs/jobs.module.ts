import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module.js';
import { TemporalModule } from '../temporal/temporal.module.js';
import { HlsPlaylistsService } from './hls-playlists.service.js';
import { JobWorkflowStarter } from './job-workflow.starter.js';
import { JobsController } from './jobs.controller.js';
import { JobsService } from './jobs.service.js';

@Module({
  imports: [TemporalModule, StorageModule],
  controllers: [JobsController],
  providers: [JobsService, HlsPlaylistsService, JobWorkflowStarter],
  // The ingestion consumer starts workflows for jobs it creates.
  exports: [JobWorkflowStarter],
})
export class JobsModule {}
