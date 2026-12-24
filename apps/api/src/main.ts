import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import type { EnvConfig } from './config/env.schema.js';
import { applyHttpSecurity } from './http-security.js';
import { applyRoutePrefix } from './route-prefix.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = app.get(Logger);
  app.useLogger(logger);

  const configService = app.get<ConfigService<EnvConfig, true>>(ConfigService);

  applyRoutePrefix(app, configService.get('API_BASE_PATH', { infer: true }));
  applyHttpSecurity(app, {
    webOrigin: configService.get('CORS_ORIGIN', { infer: true }),
    trustedProxyHops: configService.get('TRUSTED_PROXY_HOPS', { infer: true }),
  });
  app.enableShutdownHooks();

  const port = configService.get('API_PORT', { infer: true });
  await app.listen(port);
  logger.log(`API listening on http://localhost:${port}`);
}

bootstrap().catch((err) => {
  console.error('[api] Failed to start:', err);
  process.exit(1);
});
