import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { type EnvConfig, validateEnv } from './config/env.schema.js';
import { CaptionsActivities } from './activities/captions.activities.js';
import { JobStatusActivities } from './activities/job-status.activities.js';
import { MediaActivities } from './activities/media.activities.js';
import { OutputActivities } from './activities/output.activities.js';
import { AnalysisEventsConsumer } from './analysis-events/analysis-events.consumer.js';
import { AnalysisClientsModule } from './aws/analysis-clients.module.js';
import { DatabaseModule } from './db/database.module.js';
import { ProbeModule } from './probe/probe.module.js';
import { StepRecorder } from './steps/step-recorder.js';
import { StorageModule } from './storage/storage.module.js';
import { ReconcileActivities } from './reconcile/reconcile.activities.js';
import { TemporalClientModule } from './temporal/temporal-client.module.js';
import { TemporalWorkerService } from './temporal/temporal-worker.service.js';
import { TranscribeModule } from './transcribe/transcribe.module.js';
import { TranscodeModule } from './transcode/transcode.module.js';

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
    StorageModule,
    ProbeModule,
    TranscodeModule,
    AnalysisClientsModule,
    TranscribeModule,
    TemporalClientModule,
  ],
  providers: [
    AnalysisEventsConsumer,
    CaptionsActivities,
    JobStatusActivities,
    MediaActivities,
    OutputActivities,
    ReconcileActivities,
    StepRecorder,
    TemporalWorkerService,
  ],
})
export class WorkerModule {}
