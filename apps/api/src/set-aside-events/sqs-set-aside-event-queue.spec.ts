import {
  GetQueueAttributesCommand,
  ListMessageMoveTasksCommand,
  ReceiveMessageCommand,
  SQSClient,
  StartMessageMoveTaskCommand,
} from '@aws-sdk/client-sqs';
import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import { MoveInProgressError } from './set-aside-event-queue.js';
import {
  PEEK_MAX_CALLS,
  queueArnOfUrl,
  SqsSetAsideEventQueue,
} from './sqs-set-aside-event-queue.js';

const QUEUE_URL =
  'https://sqs.us-east-1.amazonaws.com/111122223333/MediaIngestion-dev-IngestQueue';
const DLQ_URL =
  'https://sqs.us-east-1.amazonaws.com/111122223333/MediaIngestion-dev-IngestDlq';
const DLQ_ARN =
  'arn:aws:sqs:us-east-1:111122223333:MediaIngestion-dev-IngestDlq';
const QUEUE_ARN =
  'arn:aws:sqs:us-east-1:111122223333:MediaIngestion-dev-IngestQueue';

const JOB_ID = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';

function s3Event(key: string): string {
  return JSON.stringify({
    Records: [
      {
        eventName: 'ObjectCreated:Post',
        s3: { bucket: { name: 'ingest' }, object: { key, size: 10 } },
      },
    ],
  });
}

function message(id: string, body: string, receiveCount = 11) {
  return {
    MessageId: id,
    ReceiptHandle: `rh-${id}`,
    Body: body,
    Attributes: {
      ApproximateFirstReceiveTimestamp: '1767225600000',
      ApproximateReceiveCount: String(receiveCount),
    },
  };
}

describe('SqsSetAsideEventQueue', () => {
  const config = {
    get: vi.fn((key: string) =>
      key === 'INGEST_DLQ_URL' ? DLQ_URL : QUEUE_URL,
    ),
  } as unknown as ConfigService<EnvConfig, true>;

  function createQueue(handle: (command: unknown) => unknown) {
    const sqs = new SQSClient({ region: 'us-east-1' });
    const send = vi
      .spyOn(sqs, 'send')
      .mockImplementation(async (command: unknown) => handle(command) as never);
    return { queue: new SqsSetAsideEventQueue(sqs, config), send };
  }

  const commandsOf = (send: ReturnType<typeof vi.fn>) =>
    send.mock.calls.map(([command]) => command as { input: unknown });

  it('counts the events in the dead-letter queue', async () => {
    const { queue, send } = createQueue(() => ({
      Attributes: { ApproximateNumberOfMessages: '2' },
    }));

    expect(await queue.count()).toBe(2);
    const [command] = commandsOf(send);
    expect(command).toBeInstanceOf(GetQueueAttributesCommand);
    expect(command?.input).toEqual({
      QueueUrl: DLQ_URL,
      AttributeNames: ['ApproximateNumberOfMessages'],
    });
  });

  describe('peek', () => {
    it('receives with a zero visibility timeout, never deletes, and reads the upload key', async () => {
      const { queue, send } = createQueue(() => ({
        Messages: [
          message('m1', s3Event(`uploads/${JOB_ID}`)),
          message('m2', s3Event('uploads/other')),
        ],
      }));

      const events = await queue.peek(2);

      expect(events).toEqual([
        {
          messageId: 'm1',
          uploadKey: `uploads/${JOB_ID}`,
          firstReceivedAt: '2026-01-01T00:00:00.000Z',
          receiveCount: 11,
        },
        {
          messageId: 'm2',
          uploadKey: 'uploads/other',
          firstReceivedAt: '2026-01-01T00:00:00.000Z',
          receiveCount: 11,
        },
      ]);
      const commands = commandsOf(send);
      expect(commands).toHaveLength(1);
      expect(commands[0]).toBeInstanceOf(ReceiveMessageCommand);
      expect(commands[0]?.input).toMatchObject({
        QueueUrl: DLQ_URL,
        VisibilityTimeout: 0,
        WaitTimeSeconds: 1,
        MessageSystemAttributeNames: [
          'ApproximateFirstReceiveTimestamp',
          'ApproximateReceiveCount',
        ],
      });
    });

    it('drops duplicates and calls again until it has enough, at most 3 times', async () => {
      const batches = [
        [
          message('m1', s3Event('uploads/a')),
          message('m1', s3Event('uploads/a')),
        ],
        [message('m1', s3Event('uploads/a'))],
        [message('m2', s3Event('uploads/b'))],
        [message('m3', s3Event('uploads/c'))],
      ];
      const { queue, send } = createQueue(() => ({
        Messages: batches.shift(),
      }));

      const events = await queue.peek(3);

      expect(events.map((e) => e.messageId)).toEqual(['m1', 'm2']);
      expect(send).toHaveBeenCalledTimes(PEEK_MAX_CALLS);
    });

    it.each([
      ['not JSON', 'oops'],
      ['not an S3 event', JSON.stringify({ hello: 'world' })],
    ])(
      'gives a null upload key for a body that is %s',
      async (_label, body) => {
        const { queue } = createQueue(() => ({
          Messages: [message('m1', body)],
        }));

        expect((await queue.peek(1))[0]?.uploadKey).toBeNull();
      },
    );
  });

  describe('latestMove', () => {
    it('reads the latest move task of the dead-letter queue', async () => {
      const { queue, send } = createQueue(() => ({
        Results: [{ Status: 'COMPLETED', ApproximateNumberOfMessagesMoved: 2 }],
      }));

      expect(await queue.latestMove()).toEqual({
        status: 'completed',
        movedCount: 2,
      });
      const [command] = commandsOf(send);
      expect(command).toBeInstanceOf(ListMessageMoveTasksCommand);
      expect(command?.input).toEqual({ SourceArn: DLQ_ARN, MaxResults: 1 });
    });

    it('is null when there never was a move', async () => {
      const { queue } = createQueue(() => ({ Results: [] }));

      expect(await queue.latestMove()).toBeNull();
    });
  });

  describe('startRedrive', () => {
    it('moves the dead-letter queue back to the upload event queue, named explicitly', async () => {
      const { queue, send } = createQueue(() => ({ Results: [] }));

      await queue.startRedrive();

      const start = commandsOf(send).find(
        (c) => c instanceof StartMessageMoveTaskCommand,
      );
      expect(start?.input).toEqual({
        SourceArn: DLQ_ARN,
        DestinationArn: QUEUE_ARN,
      });
    });

    it('refuses while a move is running', async () => {
      const { queue, send } = createQueue(() => ({
        Results: [{ Status: 'RUNNING', ApproximateNumberOfMessagesMoved: 0 }],
      }));

      await expect(queue.startRedrive()).rejects.toThrow(MoveInProgressError);
      expect(
        commandsOf(send).some((c) => c instanceof StartMessageMoveTaskCommand),
      ).toBe(false);
    });
  });

  it('derives queue ARNs from queue URLs', () => {
    expect(queueArnOfUrl(DLQ_URL)).toBe(DLQ_ARN);
    expect(() => queueArnOfUrl('http://localhost:4566/000000000000/q')).toThrow(
      'Not an SQS queue URL',
    );
  });
});
