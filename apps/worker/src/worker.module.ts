import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { type EnvConfig, validateEnv } from './config/env.schema.js';
import { JobStatusActivities } from './activities/job-status.activities.js';
import { ProcessingActivities } from './activities/processing.activities.js';
import { DatabaseModule } from './db/database.module.js';
import { TemporalWorkerService } from './temporal/temporal-worker.service.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    // nestjs-pino is configured through `pinoHttp`, but the worker has no HTTP
    // server: only the logger options (level, transport) apply.
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>) => {
        const nodeEnv = config.get('NODE_ENV', { infer: true });
        return {
          pinoHttp: {
            level: nodeEnv === 'test' ? 'silent' : 'info',
            transport:
              nodeEnv === 'development'
                ? {
                    target: 'pino-pretty',
                    options: { singleLine: true, colorize: true },
                  }
                : undefined,
          },
        };
      },
    }),
    DatabaseModule,
  ],
  providers: [JobStatusActivities, ProcessingActivities, TemporalWorkerService],
})
export class WorkerModule {}
