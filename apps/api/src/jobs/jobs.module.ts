import { Module } from '@nestjs/common';
import { TemporalModule } from '../temporal/temporal.module.js';
import { JobWorkflowStarter } from './job-workflow.starter.js';
import { JobsController } from './jobs.controller.js';
import { JobsService } from './jobs.service.js';

@Module({
  imports: [TemporalModule],
  controllers: [JobsController],
  providers: [JobsService, JobWorkflowStarter],
  // The ingestion consumer starts workflows for jobs it creates.
  exports: [JobWorkflowStarter],
})
export class JobsModule {}
