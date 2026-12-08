import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
  type SQSClient,
} from '@aws-sdk/client-sqs';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import { SqsUploadEventSource } from './sqs-upload-event-source.js';
import type { UploadEventHandler } from './upload-event-source.js';

const QUEUE_URL = 'http://localhost:4566/000000000000/ingest-events';

interface FakeMessage {
  id: string;
  receiveCount: number;
}

/**
 * A fake SQS client: each receive returns the next batch, then long-polls
 * (waits until aborted) once the batches run out.
 */
function fakeSqs(batches: FakeMessage[][]) {
  const deleted: string[] = [];
  const send = vi.fn(
    async (command: unknown, options?: { abortSignal?: AbortSignal }) => {
      if (command instanceof DeleteMessageCommand) {
        deleted.push(command.input.ReceiptHandle ?? '');
        return {};
      }
      if (command instanceof ReceiveMessageCommand) {
        const batch = batches.shift();
        if (batch) {
          return {
            Messages: batch.map((m) => ({
              MessageId: m.id,
              ReceiptHandle: `rh-${m.id}`,
              Body: `body-${m.id}`,
              Attributes: { ApproximateReceiveCount: String(m.receiveCount) },
            })),
          };
        }
        return new Promise((_resolve, reject) => {
          options?.abortSignal?.addEventListener('abort', () =>
            reject(new Error('aborted')),
          );
        });
      }
      throw new Error('unexpected command');
    },
  );
  return { client: { send } as unknown as SQSClient, send, deleted };
}

const config = {
  get: () => QUEUE_URL,
} as unknown as ConfigService<EnvConfig, true>;

describe('SqsUploadEventSource', () => {
  beforeAll(() => {
    Logger.overrideLogger(false);
  });

  it('passes each body with its receive count and deletes only done messages', async () => {
    const sqs = fakeSqs([
      [
        { id: 'a', receiveCount: 1 },
        { id: 'b', receiveCount: 4 },
      ],
    ]);
    const handler = vi.fn<UploadEventHandler>(async (body) =>
      body === 'body-a' ? 'done' : 'retry',
    );
    const source = new SqsUploadEventSource(sqs.client, config);

    source.start(handler);
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    await source.stop();

    expect(handler).toHaveBeenCalledWith('body-a', 1);
    expect(handler).toHaveBeenCalledWith('body-b', 4);
    expect(sqs.deleted).toEqual(['rh-a']);
  });

  it('keeps a message whose handler throws and goes on with the next', async () => {
    const sqs = fakeSqs([
      [
        { id: 'a', receiveCount: 1 },
        { id: 'b', receiveCount: 1 },
      ],
    ]);
    const handler = vi.fn<UploadEventHandler>(async (body) => {
      if (body === 'body-a') {
        throw new Error('database unavailable');
      }
      return 'done';
    });
    const source = new SqsUploadEventSource(sqs.client, config);

    source.start(handler);
    await vi.waitFor(() => expect(sqs.deleted).toEqual(['rh-b']));
    await source.stop();
  });

  it('long-polls the configured queue with receive counts', async () => {
    const sqs = fakeSqs([]);
    const source = new SqsUploadEventSource(sqs.client, config);

    source.start(vi.fn());
    await vi.waitFor(() => expect(sqs.send).toHaveBeenCalled());
    await source.stop();

    const command = sqs.send.mock.calls[0]?.[0] as ReceiveMessageCommand;
    expect(command.input).toMatchObject({
      QueueUrl: QUEUE_URL,
      WaitTimeSeconds: 20,
      MessageSystemAttributeNames: ['ApproximateReceiveCount'],
    });
  });

  it('stops a long poll in progress', async () => {
    const sqs = fakeSqs([]);
    const source = new SqsUploadEventSource(sqs.client, config);

    source.start(vi.fn());
    await vi.waitFor(() => expect(sqs.send).toHaveBeenCalled());

    await expect(source.stop()).resolves.toBeUndefined();
    expect(sqs.send).toHaveBeenCalledTimes(1);
  });
});
