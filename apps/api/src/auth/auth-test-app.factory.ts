import {
  AUTHENTICATION_MODULE_OPTIONS,
  type AuthenticationModuleOptions,
} from '@nestjs/authentication';
import {
  Global,
  type INestApplication,
  Module,
  type Provider,
  StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe,
  type Type,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { TestDb } from '@repo/db/testing';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter.js';
import { validateEnv } from '../config/env.schema.js';
import { DRIZZLE_DB } from '../db/database.module.js';
import { applyHttpSecurity } from '../http-security.js';
import { applyRoutePrefix } from '../route-prefix.js';
import { ThrottlingModule } from '../throttling/throttling.module.js';
import { AuthModule } from './auth.module.js';

export const TEST_JWT_SECRET = 'test-secret-that-is-at-least-32-bytes-long';

export const TEST_ENV = {
  NODE_ENV: 'test',
  INGEST_BUCKET: 'ingest-bucket',
  MEDIA_BUCKET: 'media-bucket',
  INGEST_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/000000000000/q',
  INGEST_DLQ_URL: 'https://sqs.us-east-1.amazonaws.com/000000000000/dlq',
  JWT_SECRET: TEST_JWT_SECRET,
};

export interface AuthTestApp {
  app: INestApplication;
  baseUrl: string;
}

/**
 * The real AuthModule and rate limits on PGlite, with the app's global pipe,
 * serializer, error filter and HTTP protections, listening on a random port. `now` (epoch ms) replaces the
 * token clocks, for lifetime tests.
 */
export async function createAuthTestApp(
  testDb: TestDb,
  {
    env = {},
    now,
    controllers = [],
    providers = [],
  }: {
    env?: Record<string, string>;
    now?: () => number;
    controllers?: Type[];
    providers?: Provider[];
  } = {},
): Promise<AuthTestApp> {
  @Global()
  @Module({
    providers: [{ provide: DRIZZLE_DB, useValue: testDb.db }],
    exports: [DRIZZLE_DB],
  })
  class TestDatabaseModule {}

  const config = validateEnv({ ...TEST_ENV, ...env });
  let builder = Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        // The test env only, never the process's or apps/api/.env.
        validate: () => config,
      }),
      TestDatabaseModule,
      AuthModule,
      ThrottlingModule,
    ],
    controllers,
    providers: [
      ...providers,
      { provide: APP_FILTER, useClass: AllExceptionsFilter },
      { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
      {
        provide: APP_INTERCEPTOR,
        useClass: StandardSchemaSerializerInterceptor,
      },
    ],
  });

  if (now) {
    const refreshTtl = config.REFRESH_TOKEN_TTL;
    const options: AuthenticationModuleOptions = {
      accessToken: {
        key: config.JWT_SECRET,
        issuer: config.JWT_ISSUER,
        audience: config.JWT_AUDIENCE,
        ttl: config.ACCESS_TOKEN_TTL,
        now,
      },
      refreshToken: { ttl: refreshTtl, absoluteTtl: refreshTtl, now },
    };
    builder = builder
      .overrideProvider(AUTHENTICATION_MODULE_OPTIONS)
      .useValue(options);
  }

  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ logger: false });
  applyRoutePrefix(app, config.API_BASE_PATH);
  applyHttpSecurity(app, {
    webOrigin: config.CORS_ORIGIN,
    trustedProxyHops: config.TRUSTED_PROXY_HOPS,
  });
  await app.listen(0, '127.0.0.1');
  return { app, baseUrl: await app.getUrl() };
}
