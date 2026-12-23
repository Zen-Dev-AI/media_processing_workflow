import { setTimeout as sleep } from 'node:timers/promises';
import {
  DeleteMessageCommand,
  type Message,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Client, WorkflowNotFoundError } from '@temporalio/client';
import { SQS_CLIENT } from '../aws/analysis-clients.module.js';
import type { EnvConfig } from '../config/env.schema.js';
import { TEMPORAL_CLIENT } from '../temporal/temporal-client.module.js';
import { parseAnalysisEvent } from './analysis-event.js';
import { ANALYSIS_JOB_ENDED_SIGNAL } from './analysis-job-ended.js';

/** Long-poll wait per receive call (the SQS maximum). */
export const RECEIVE_WAIT_SECONDS = 20;
/** Pause after a failed receive call, e.g. while the queue is unreachable. */
export const RECEIVE_ERROR_BACKOFF_MS = 5_000;

/**
 * Turns the events of managed analysis services into signals for the
 * workflows waiting on them (add-captions D2). A message is deleted once its
 * workflow has the signal, or when no retry could deliver it. If Temporal is
 * unreachable it stays, and SQS delivers it again. Losing one is not fatal:
 * the workflow checks the service itself every 10 minutes (D3).
 */
@Injectable()
export class AnalysisEventsConsumer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(AnalysisEventsConsumer.name);
  private readonly abort = new AbortController();
  private loop: Promise<void> | null = null;

  constructor(
    @Inject(SQS_CLIENT) private readonly sqs: SQSClient,
    @Inject(TEMPORAL_CLIENT) private readonly temporal: Client,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('CAPTIONS_ENABLED', { infer: true })) {
      this.logger.log('Captions are off: not polling for analysis events');
      return;
    }
    const analysis = {
      queueUrl: this.config.get('ANALYSIS_EVENTS_QUEUE_URL', { infer: true })!,
      jobPrefix: this.config.get('ANALYSIS_JOB_PREFIX', { infer: true })!,
    };
    this.loop = this.poll(analysis.queueUrl, analysis.jobPrefix);
    this.logger.log(`Polling ${analysis.queueUrl} for analysis events`);
  }

  // Before the Temporal and AWS clients close in onApplicationShutdown.
  async onModuleDestroy(): Promise<void> {
    this.abort.abort();
    await this.loop;
  }

  private async poll(queueUrl: string, jobPrefix: string): Promise<void> {
    const { signal } = this.abort;
    while (!signal.aborted) {
      let messages: Message[];
      try {
        const response = await this.sqs.send(
          new ReceiveMessageCommand({
            QueueUrl: queueUrl,
            WaitTimeSeconds: RECEIVE_WAIT_SECONDS,
            MaxNumberOfMessages: 10,
          }),
          { abortSignal: signal },
        );
        messages = response.Messages ?? [];
      } catch (err) {
        if (signal.aborted) break;
        this.logger.error(
          `Receiving analysis events failed, retrying in ${RECEIVE_ERROR_BACKOFF_MS} ms: ${String(err)}`,
        );
        await sleep(RECEIVE_ERROR_BACKOFF_MS, undefined, { signal }).catch(
          () => undefined,
        );
        continue;
      }
      // Messages already received are finished even during shutdown: each
      // takes one signal call.
      for (const message of messages) {
        if (await this.handle(message, jobPrefix)) {
          await this.remove(queueUrl, message);
        }
      }
    }
  }

  /** True when the message is dealt with and can be deleted. */
  private async handle(message: Message, jobPrefix: string): Promise<boolean> {
    const event = parseAnalysisEvent(message.Body ?? '', jobPrefix);
    if (!event) {
      this.logger.warn(
        `Analysis event ${message.MessageId} is not for this stage's jobs, dropped`,
      );
      return true;
    }
    const { jobId, result } = event;
    try {
      // The workflow ID is the job ID.
      await this.temporal.workflow
        .getHandle(jobId)
        .signal(ANALYSIS_JOB_ENDED_SIGNAL, result);
      this.logger.log(`Job ${jobId}: ${result.service} job ${result.status}`);
      return true;
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) {
        this.logger.log(`Job ${jobId}: run already ended, event dropped`);
        return true;
      }
      this.logger.error(
        `Signalling job ${jobId} failed, it will be retried: ${String(err)}`,
      );
      return false;
    }
  }

  private async remove(queueUrl: string, message: Message): Promise<void> {
    try {
      await this.sqs.send(
        new DeleteMessageCommand({
          QueueUrl: queueUrl,
          ReceiptHandle: message.ReceiptHandle,
        }),
      );
    } catch (err) {
      // Delivered again, and harmless: the workflow keeps the first result.
      this.logger.warn(
        `Deleting analysis event ${message.MessageId} failed: ${String(err)}`,
      );
    }
  }
}
