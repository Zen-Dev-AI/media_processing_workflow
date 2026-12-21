import { randomUUID } from 'node:crypto';
import {
  Module,
  StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { AuthModule } from './auth/auth.module.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import {
  requestLogLevel,
  serializeRequest,
  serializeResponse,
} from './common/logging/http-logging.js';
import { type EnvConfig, validateEnv } from './config/env.schema.js';
import { DatabaseModule } from './db/database.module.js';
import { HealthModule } from './health/health.module.js';
import { IngestionModule } from './ingestion/ingestion.module.js';
import { JobEventsModule } from './job-events/job-events.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { SetAsideEventsModule } from './set-aside-events/set-aside-events.module.js';
import { ThrottlingModule } from './throttling/throttling.module.js';
import { UploadsModule } from './uploads/uploads.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    LoggerModule.forRootAsync({
      imports: [ConfigModule],
      providers: [],
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>) => {
        const nodeEnv = config.get('NODE_ENV', { infer: true });
        return {
          pinoHttp: {
            level: nodeEnv === 'test' ? 'silent' : 'info',
            genReqId: (req, res) => {
              const incoming = req.headers['x-request-id'];
              const id =
                typeof incoming === 'string' && incoming.length > 0
                  ? incoming
                  : randomUUID();
              res.setHeader('x-request-id', id);
              return id;
            },
            // One short line per request: no headers, no successful health
            // checks, and 4xx/5xx at warn/error (common/logging).
            serializers: { req: serializeRequest, res: serializeResponse },
            customLogLevel: requestLogLevel,
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                "res.headers['set-cookie']",
              ],
              censor: '[REDACTED]',
            },
            transport:
              nodeEnv === 'development'
                ? {
                    target: 'pino-pretty',
                    options: {
                      singleLine: true,
                      colorize: true,
                    },
                  }
                : undefined,
          },
        };
      },
    }),
    DatabaseModule,
    AuthModule,
    ThrottlingModule,
    HealthModule,
    IngestionModule,
    JobsModule,
    JobEventsModule,
    UploadsModule,
    SetAsideEventsModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_PIPE,
      useClass: StandardSchemaValidationPipe,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: StandardSchemaSerializerInterceptor,
    },
  ],
})
export class AppModule {}
