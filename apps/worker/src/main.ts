import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { WorkerModule } from './worker.module.js';

// The worker is a Nest application context: DI, config and logging, but no
// HTTP server (design D6). TemporalWorkerService starts polling on bootstrap
// and stops the worker when Nest shuts down.
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
}

bootstrap().catch((err: unknown) => {
  console.error('[worker] Failed to start:', err);
  process.exit(1);
});
