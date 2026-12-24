import { fileURLToPath } from 'node:url';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { transcodeTaskQueue } from '@repo/contracts/processing';
import type { Client } from '@temporalio/client';
import type { Duration } from '@temporalio/common';
import {
  DefaultLogger,
  type LogEntry,
  NativeConnection,
  Runtime,
  Worker,
} from '@temporalio/worker';
import type {
  JobActivities,
  ReconcileActivitiesApi,
} from '../activities/activities.js';
import { CaptionsActivities } from '../activities/captions.activities.js';
import { JobStatusActivities } from '../activities/job-status.activities.js';
import { MediaActivities } from '../activities/media.activities.js';
import { OutputActivities } from '../activities/output.activities.js';
import type { EnvConfig } from '../config/env.schema.js';
import { temporalConnectionOptionsFrom } from './temporal-connection.js';
import {
  reconcileScheduleId,
  upsertReconcileSchedule,
} from '../reconcile/reconcile-schedule.js';
import { ReconcileActivities } from '../reconcile/reconcile.activities.js';
import { removeStaleWorkDirs } from '../activities/work-dir.js';
import { assertSearchAttributesRegistered } from './search-attributes-check.js';
import { TEMPORAL_CLIENT } from './temporal-client.module.js';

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
  private workers: Worker[] = [];
  private running?: Promise<unknown>;

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly jobStatus: JobStatusActivities,
    private readonly media: MediaActivities,
    private readonly outputs: OutputActivities,
    private readonly captions: CaptionsActivities,
    private readonly reconcile: ReconcileActivities,
    @Inject(TEMPORAL_CLIENT) private readonly client: Client,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    installRuntime(this.logger);

    await assertSearchAttributesRegistered(this.client);

    const removed = await removeStaleWorkDirs();
    if (removed > 0) {
      this.logger.log(`Removed ${removed} work folders left by earlier runs`);
    }

    const address = this.config.get('TEMPORAL_ADDRESS', { infer: true });
    const namespace = this.config.get('TEMPORAL_NAMESPACE', { infer: true });
    const taskQueue = this.config.get('TEMPORAL_TASK_QUEUE', { infer: true });

    const transcodeQueue = transcodeTaskQueue(taskQueue);
    const concurrency = this.config.get('TRANSCODE_CONCURRENCY', {
      infer: true,
    });

    this.connection = await NativeConnection.connect(
      temporalConnectionOptionsFrom(this.config),
    );
    const activities = this.activities();
    // Workflows, status writes, promote, probe, thumbnail and the playlist.
    const main = await Worker.create({
      connection: this.connection,
      namespace,
      taskQueue,
      workflowsPath: fileURLToPath(
        new URL('../workflows/index.js', import.meta.url),
      ),
      activities,
    });
    // Transcodes only, a few at a time, so ten uploads do not start forty
    // ffmpeg processes at once (add-processing-pipeline design D6).
    const transcode = await Worker.create({
      connection: this.connection,
      namespace,
      taskQueue: transcodeQueue,
      activities: {
        createPreview: this.outputs.createPreview.bind(this.outputs),
        createHlsRendition: this.outputs.createHlsRendition.bind(this.outputs),
      },
      maxConcurrentActivityTaskExecutions: concurrency,
    });
    this.workers = [main, transcode];

    // run() resolves only after shutdown; keep the promises to await on stop.
    this.running = Promise.all(
      this.workers.map((worker) =>
        worker.run().catch((err: unknown) => {
          this.logger.error(
            `Temporal worker stopped with an error: ${String(err)}`,
          );
          process.exit(1);
        }),
      ),
    );
    // The env schema only accepts values like `2m`, which are Durations.
    const interval = this.config.get('RECONCILE_INTERVAL', {
      infer: true,
    }) as Duration;
    const schedule = await upsertReconcileSchedule(this.client, {
      taskQueue,
      interval,
    });
    this.logger.log(
      `Schedule ${reconcileScheduleId(taskQueue)} ${schedule}: every ${interval}`,
    );
    this.logger.log(
      `Polling task queues "${taskQueue}" and "${transcodeQueue}" (${concurrency} transcodes at once) in namespace "${namespace}" on ${address}`,
    );
  }

  // Nest runs every onModuleDestroy hook before any onApplicationShutdown
  // hook. Draining here means in-flight activities finish while the database
  // and S3 connections (closed in onApplicationShutdown) are still open.
  async onModuleDestroy(): Promise<void> {
    for (const worker of this.workers) {
      if (worker.getState() === 'RUNNING') {
        this.logger.log(`Shutting down the ${worker.options.taskQueue} worker`);
        // Stops polling and waits for in-flight tasks to finish.
        worker.shutdown();
      }
    }
    await this.running;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.connection?.close();
  }

  private activities(): JobActivities & ReconcileActivitiesApi {
    return {
      markRunning: this.jobStatus.markRunning.bind(this.jobStatus),
      markFailed: this.jobStatus.markFailed.bind(this.jobStatus),
      markAwaitingReview: this.jobStatus.markAwaitingReview.bind(
        this.jobStatus,
      ),
      markReviewed: this.jobStatus.markReviewed.bind(this.jobStatus),
      markStepFailed: this.jobStatus.markStepFailed.bind(this.jobStatus),
      markStepSucceeded: this.jobStatus.markStepSucceeded.bind(this.jobStatus),
      markStepsSkipped: this.jobStatus.markStepsSkipped.bind(this.jobStatus),
      promoteSource: this.media.promoteSource.bind(this.media),
      probeMedia: this.media.probeMedia.bind(this.media),
      createThumbnail: this.outputs.createThumbnail.bind(this.outputs),
      createPreview: this.outputs.createPreview.bind(this.outputs),
      createHlsRendition: this.outputs.createHlsRendition.bind(this.outputs),
      writeHlsPlaylist: this.outputs.writeHlsPlaylist.bind(this.outputs),
      startCaptions: this.captions.startCaptions.bind(this.captions),
      checkCaptions: this.captions.checkCaptions.bind(this.captions),
      finishCaptions: this.captions.finishCaptions.bind(this.captions),
      removeCaptionsJob: this.captions.removeCaptionsJob.bind(this.captions),
      findUnfinishedJobs: this.reconcile.findUnfinishedJobs.bind(
        this.reconcile,
      ),
      reconcileJob: this.reconcile.reconcileJob.bind(this.reconcile),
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
