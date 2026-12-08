import { setTimeout as sleep } from 'node:timers/promises';
import {
  DeleteMessageCommand,
  type Message,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SQS_CLIENT } from '../aws/aws.module.js';
import type { EnvConfig } from '../config/env.schema.js';
import type {
  UploadEventHandler,
  UploadEventSource,
} from './upload-event-source.js';

/** Long-poll wait per receive call (the SQS maximum). */
export const RECEIVE_WAIT_SECONDS = 20;
/** Pause after a failed receive call, e.g. while the queue is unreachable. */
export const RECEIVE_ERROR_BACKOFF_MS = 5_000;

/**
 * Long-polls the upload events queue (design D6). Messages are handled one at
 * a time; a message is deleted only when its handler returns `done`, so a
 * `retry` (or a crash) makes SQS deliver it again after the visibility
 * timeout, and to the dead-letter queue after too many receives.
 */
@Injectable()
export class SqsUploadEventSource implements UploadEventSource {
  private readonly logger = new Logger(SqsUploadEventSource.name);
  private readonly queueUrl: string;
  private abort: AbortController | null = null;
  private loop: Promise<void> | null = null;

  constructor(
    @Inject(SQS_CLIENT) private readonly sqs: SQSClient,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.queueUrl = config.get('INGEST_QUEUE_URL', { infer: true });
  }

  start(handler: UploadEventHandler): void {
    if (this.loop) {
      return;
    }
    this.abort = new AbortController();
    this.loop = this.poll(handler, this.abort.signal);
    this.logger.log(`Polling ${this.queueUrl} for upload events`);
  }

  async stop(): Promise<void> {
    this.abort?.abort();
    await this.loop;
    this.loop = null;
    this.abort = null;
  }

  private async poll(
    handler: UploadEventHandler,
    signal: AbortSignal,
  ): Promise<void> {
    while (!signal.aborted) {
      let messages: Message[];
      try {
        const response = await this.sqs.send(
          new ReceiveMessageCommand({
            QueueUrl: this.queueUrl,
            WaitTimeSeconds: RECEIVE_WAIT_SECONDS,
            MaxNumberOfMessages: 10,
            MessageSystemAttributeNames: ['ApproximateReceiveCount'],
          }),
          { abortSignal: signal },
        );
        messages = response.Messages ?? [];
      } catch (err) {
        if (signal.aborted) {
          break;
        }
        this.logger.error(
          `Receiving upload events failed, retrying in ${RECEIVE_ERROR_BACKOFF_MS} ms: ${String(err)}`,
        );
        await sleep(RECEIVE_ERROR_BACKOFF_MS, undefined, { signal }).catch(
          () => undefined,
        );
        continue;
      }

      // Messages already received are finished even during shutdown: each
      // handler call is short (a HEAD, an insert, a bounded workflow start).
      for (const message of messages) {
        await this.handle(message, handler);
      }
    }
  }

  private async handle(
    message: Message,
    handler: UploadEventHandler,
  ): Promise<void> {
    const receiveCount = Number(
      message.Attributes?.ApproximateReceiveCount ?? '1',
    );
    let result: Awaited<ReturnType<UploadEventHandler>>;
    try {
      result = await handler(message.Body ?? '', receiveCount);
    } catch (err) {
      this.logger.error(
        `Handling upload event ${message.MessageId} failed, it will be retried: ${String(err)}`,
      );
      return;
    }

    if (result === 'done') {
      try {
        await this.sqs.send(
          new DeleteMessageCommand({
            QueueUrl: this.queueUrl,
            ReceiptHandle: message.ReceiptHandle,
          }),
        );
      } catch (err) {
        // Redelivery is harmless: handling is idempotent.
        this.logger.warn(
          `Deleting upload event ${message.MessageId} failed: ${String(err)}`,
        );
      }
    }
  }
}
