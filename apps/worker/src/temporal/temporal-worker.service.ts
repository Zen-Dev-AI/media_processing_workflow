import { fileURLToPath } from 'node:url';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DefaultLogger,
  type LogEntry,
  NativeConnection,
  Runtime,
  Worker,
} from '@temporalio/worker';
import type { JobActivities } from '../activities/activities.js';
import { JobStatusActivities } from '../activities/job-status.activities.js';
import { MediaActivities } from '../activities/media.activities.js';
import { OutputActivities } from '../activities/output.activities.js';
import type { EnvConfig } from '../config/env.schema.js';

/**
 * Hosts the Temporal worker inside the Nest application context (design D6).
 * Activities are Nest providers (so they get DI); their methods are bound
 * into the plain object Temporal expects. Workflows are bundled from the
 * compiled `.js` output (design D7) and never touch Nest.
 */
@Injectable()
export class TemporalWorkerService
  implements OnApplicationBootstrap, OnModuleDestroy, OnApplicationShutdown
{
  private readonly logger = new Logger(TemporalWorkerService.name);
  private connection?: NativeConnection;
  private worker?: Worker;
  private running?: Promise<void>;

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly jobStatus: JobStatusActivities,
    private readonly media: MediaActivities,
    private readonly outputs: OutputActivities,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    installRuntime(this.logger);

    const address = this.config.get('TEMPORAL_ADDRESS', { infer: true });
    const namespace = this.config.get('TEMPORAL_NAMESPACE', { infer: true });
    const taskQueue = this.config.get('TEMPORAL_TASK_QUEUE', { infer: true });

    this.connection = await NativeConnection.connect({ address });
    this.worker = await Worker.create({
      connection: this.connection,
      namespace,
      taskQueue,
      workflowsPath: fileURLToPath(
        new URL('../workflows/index.js', import.meta.url),
      ),
      activities: this.activities(),
    });

    // run() resolves only after shutdown; keep the promise to await on stop.
    this.running = this.worker.run().catch((err: unknown) => {
      this.logger.error(
        `Temporal worker stopped with an error: ${String(err)}`,
      );
      process.exit(1);
    });
    this.logger.log(
      `Polling task queue "${taskQueue}" in namespace "${namespace}" on ${address}`,
    );
  }

  // Nest runs every onModuleDestroy hook before any onApplicationShutdown
  // hook. Draining here means in-flight activities finish while the database
  // and S3 connections (closed in onApplicationShutdown) are still open.
  async onModuleDestroy(): Promise<void> {
    if (this.worker?.getState() === 'RUNNING') {
      this.logger.log('Shutting down Temporal worker');
      // Stops polling and waits for in-flight tasks to finish.
      this.worker.shutdown();
    }
    await this.running;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.connection?.close();
  }

  private activities(): JobActivities {
    return {
      markRunning: this.jobStatus.markRunning.bind(this.jobStatus),
      markSucceeded: this.jobStatus.markSucceeded.bind(this.jobStatus),
      markFailed: this.jobStatus.markFailed.bind(this.jobStatus),
      markAwaitingReview: this.jobStatus.markAwaitingReview.bind(
        this.jobStatus,
      ),
      markReviewed: this.jobStatus.markReviewed.bind(this.jobStatus),
      markStepFailed: this.jobStatus.markStepFailed.bind(this.jobStatus),
      markStepsSkipped: this.jobStatus.markStepsSkipped.bind(this.jobStatus),
      promoteSource: this.media.promoteSource.bind(this.media),
      probeMedia: this.media.probeMedia.bind(this.media),
      createThumbnail: this.outputs.createThumbnail.bind(this.outputs),
      createPreview: this.outputs.createPreview.bind(this.outputs),
      createHlsRendition: this.outputs.createHlsRendition.bind(this.outputs),
      writeHlsPlaylist: this.outputs.writeHlsPlaylist.bind(this.outputs),
    };
  }
}

/**
 * Configures the Temporal SDK runtime once per process: route its logs
 * through Nest's logger, and leave signal handling to Nest
 * (`enableShutdownHooks` in main.ts) so only one place stops the worker.
 */
function installRuntime(logger: Logger): void {
  Runtime.install({
    shutdownSignals: [],
    logger: new DefaultLogger('WARN', (entry: LogEntry) => {
      const message = `[temporal] ${entry.message}`;
      if (entry.level === 'ERROR') {
        logger.error(message);
      } else {
        logger.warn(message);
      }
    }),
  });
}
