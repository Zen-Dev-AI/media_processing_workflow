import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createNotificationListener } from '@repo/db';
import type { EnvConfig } from '../config/env.schema.js';
import { JOB_CHANGE_FEED } from './job-change-feed.js';
import { JobEventStreams } from './job-event-streams.js';
import { JobEventsController } from './job-events.controller.js';
import {
  JOB_NOTIFICATION_LISTENER,
  PostgresJobChangeFeed,
} from './postgres-job-change-feed.js';

/**
 * Live job updates (add-live-job-updates): the database triggers announce
 * changes, PostgresJobChangeFeed listens, and GET /job-events streams them.
 */
@Module({
  controllers: [JobEventsController],
  providers: [
    {
      provide: JOB_NOTIFICATION_LISTENER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>) =>
        createNotificationListener(config.get('DATABASE_URL', { infer: true })),
    },
    { provide: JOB_CHANGE_FEED, useClass: PostgresJobChangeFeed },
    JobEventStreams,
  ],
})
export class JobEventsModule {}
