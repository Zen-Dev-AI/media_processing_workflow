import {
  GetQueueAttributesCommand,
  ListMessageMoveTasksCommand,
  type Message,
  ReceiveMessageCommand,
  SQSClient,
  StartMessageMoveTaskCommand,
} from '@aws-sdk/client-sqs';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  MOVE_STATUSES,
  type MoveStatus,
  type SetAsideEvent,
} from '@repo/contracts/uploads';
import { SQS_CLIENT } from '../aws/aws.module.js';
import type { EnvConfig } from '../config/env.schema.js';
import { parseS3Message } from '../ingestion/s3-event.js';
import {
  type EventMove,
  MoveInProgressError,
  type SetAsideEventQueue,
} from './set-aside-event-queue.js';

/** Receive calls per listing, at most (design D11). */
export const PEEK_MAX_CALLS = 3;

/**
 * SQS implementation of SetAsideEventQueue (add-processing-pipeline design
 * D11, D12). Peeking receives with a zero visibility timeout and never
 * deletes, so the queue is unchanged; the redrive is SQS's own message move
 * task, with both queues named explicitly.
 */
@Injectable()
export class SqsSetAsideEventQueue implements SetAsideEventQueue {
  private readonly dlqUrl: string;
  private readonly dlqArn: string;
  private readonly queueArn: string;

  constructor(
    @Inject(SQS_CLIENT) private readonly sqs: SQSClient,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.dlqUrl = config.get('INGEST_DLQ_URL', { infer: true });
    this.dlqArn = queueArnOfUrl(this.dlqUrl);
    this.queueArn = queueArnOfUrl(
      config.get('INGEST_QUEUE_URL', { infer: true }),
    );
  }

  async count(): Promise<number> {
    const { Attributes } = await this.sqs.send(
      new GetQueueAttributesCommand({
        QueueUrl: this.dlqUrl,
        AttributeNames: ['ApproximateNumberOfMessages'],
      }),
    );
    return Number(Attributes?.ApproximateNumberOfMessages ?? 0);
  }

  async peek(max: number): Promise<SetAsideEvent[]> {
    const found = new Map<string, SetAsideEvent>();
    for (let call = 0; call < PEEK_MAX_CALLS && found.size < max; call++) {
      const { Messages = [] } = await this.sqs.send(
        new ReceiveMessageCommand({
          QueueUrl: this.dlqUrl,
          MaxNumberOfMessages: 10,
          // Visible again at once: listing never hides or takes an event.
          VisibilityTimeout: 0,
          WaitTimeSeconds: 1,
          MessageSystemAttributeNames: [
            'ApproximateFirstReceiveTimestamp',
            'ApproximateReceiveCount',
          ],
        }),
      );
      // With a zero visibility timeout one call can return a message twice.
      for (const message of Messages) {
        if (message.MessageId && found.size < max) {
          found.set(message.MessageId, toEvent(message));
        }
      }
    }
    return [...found.values()];
  }

  async latestMove(): Promise<EventMove | null> {
    const { Results = [] } = await this.sqs.send(
      new ListMessageMoveTasksCommand({
        SourceArn: this.dlqArn,
        MaxResults: 1,
      }),
    );
    const [latest] = Results;
    if (!latest?.Status) return null;
    return {
      status: toMoveStatus(latest.Status),
      movedCount: latest.ApproximateNumberOfMessagesMoved ?? 0,
    };
  }

  async startRedrive(): Promise<void> {
    if ((await this.latestMove())?.status === 'running') {
      throw new MoveInProgressError();
    }
    // The destination is explicit: without it SQS returns each message to
    // the queue it came from, and fails for messages sent here directly.
    await this.sqs.send(
      new StartMessageMoveTaskCommand({
        SourceArn: this.dlqArn,
        DestinationArn: this.queueArn,
      }),
    );
  }
}

function toEvent(message: Message): SetAsideEvent {
  const parsed = parseS3Message(message.Body ?? '');
  const firstReceived = Number(
    message.Attributes?.ApproximateFirstReceiveTimestamp,
  );
  return {
    messageId: message.MessageId ?? '',
    uploadKey:
      parsed.kind === 'objects-created'
        ? (parsed.records[0]?.key ?? null)
        : null,
    firstReceivedAt: new Date(
      Number.isFinite(firstReceived) ? firstReceived : 0,
    ).toISOString(),
    receiveCount: Number(message.Attributes?.ApproximateReceiveCount ?? 0),
  };
}

function toMoveStatus(status: string): MoveStatus {
  const lower = status.toLowerCase();
  return (MOVE_STATUSES as readonly string[]).includes(lower)
    ? (lower as MoveStatus)
    : 'failed';
}

/**
 * `https://sqs.<region>.amazonaws.com/<account>/<name>` ->
 * `arn:aws:sqs:<region>:<account>:<name>`, so no call (or permission) is
 * needed to look the ARN up.
 */
export function queueArnOfUrl(queueUrl: string): string {
  const match =
    /^https:\/\/sqs\.([a-z0-9-]+)\.amazonaws\.com\/(\d{12})\/([\w-]+)$/.exec(
      queueUrl,
    );
  if (!match) throw new Error(`Not an SQS queue URL: ${queueUrl}`);
  const [, region, account, name] = match;
  return `arn:aws:sqs:${region}:${account}:${name}`;
}
