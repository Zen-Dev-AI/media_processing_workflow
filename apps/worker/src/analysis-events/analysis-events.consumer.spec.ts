import {
  DeleteMessageCommand,
  type Message,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import type { ConfigService } from '@nestjs/config';
import { type Client, WorkflowNotFoundError } from '@temporalio/client';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import { captionsJobName, parseAnalysisEvent } from './analysis-event.js';
import { AnalysisEventsConsumer } from './analysis-events.consumer.js';

const JOB_ID = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';
const PREFIX = 'MediaIngestion-dev';
const NAME = captionsJobName(PREFIX, JOB_ID);
const QUEUE_URL = 'https://sqs.us-east-1.amazonaws.com/111122223333/analysis';

const event = (detail: Record<string, unknown> = {}) =>
  JSON.stringify({
    source: 'aws.transcribe',
    'detail-type': 'Transcribe Job State Change',
    detail: {
      TranscriptionJobName: NAME,
      TranscriptionJobStatus: 'COMPLETED',
      ...detail,
    },
  });
const DONE = {
  service: 'transcribe',
  providerJobId: NAME,
  status: 'completed',
};

describe('parseAnalysisEvent', () => {
  it('reads the job and the result', () => {
    expect(parseAnalysisEvent(event(), PREFIX)).toEqual({
      jobId: JOB_ID,
      result: DONE,
    });
    expect(
      parseAnalysisEvent(
        event({ TranscriptionJobStatus: 'FAILED', FailureReason: 'No audio' }),
        PREFIX,
      )?.result,
    ).toEqual({ ...DONE, status: 'failed', failureReason: 'No audio' });
  });

  it.each([
    ['text that is not JSON', 'nope'],
    ['another shape', '{"source":"aws.s3"}'],
    [
      "another stage's job",
      event({ TranscriptionJobName: `MediaIngestion-e2e-captions-${JOB_ID}` }),
    ],
    [
      'a name without a job ID',
      event({ TranscriptionJobName: `${PREFIX}-captions-x` }),
    ],
    ['a job still running', event({ TranscriptionJobStatus: 'IN_PROGRESS' })],
  ])('answers null for %s', (_what, body) => {
    expect(parseAnalysisEvent(body, PREFIX)).toBeNull();
  });
});

describe('AnalysisEventsConsumer', () => {
  /** Delivers one message, then an empty queue until the consumer stops. */
  async function deliver(
    body: string,
    signal = vi.fn(async () => {}),
    enabled = true,
  ) {
    const sqs = new SQSClient({
      region: 'us-east-1',
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    });
    const sent: unknown[] = [];
    let received = 0;
    let secondPoll!: () => void;
    const polledAgain = new Promise<void>((r) => (secondPoll = r));
    vi.spyOn(sqs, 'send').mockImplementation((async (
      command: unknown,
      options?: { abortSignal: AbortSignal },
    ) => {
      sent.push(command);
      if (!(command instanceof ReceiveMessageCommand)) return {};
      if (++received === 1) {
        const message: Message = {
          MessageId: 'm1',
          ReceiptHandle: 'r1',
          Body: body,
        };
        return { Messages: [message] };
      }
      secondPoll();
      return new Promise((_resolve, reject) => {
        options!.abortSignal.addEventListener('abort', () =>
          reject(new Error('aborted')),
        );
      });
    }) as never);
    const getHandle = vi.fn(() => ({ signal }));
    const settings: Record<string, unknown> = {
      CAPTIONS_ENABLED: enabled,
      ANALYSIS_EVENTS_QUEUE_URL: QUEUE_URL,
      ANALYSIS_JOB_PREFIX: PREFIX,
    };
    const consumer = new AnalysisEventsConsumer(
      sqs,
      { workflow: { getHandle } } as unknown as Client,
      { get: (key: string) => settings[key] } as unknown as ConfigService<
        EnvConfig,
        true
      >,
    );
    consumer.onApplicationBootstrap();
    if (enabled) await polledAgain;
    // Resolves only because stopping aborts the long poll.
    await consumer.onModuleDestroy();
    return {
      getHandle,
      signal,
      sent,
      deleted: sent.filter((c) => c instanceof DeleteMessageCommand),
    };
  }

  it("signals the job's workflow, then deletes the message", async () => {
    const { getHandle, signal, deleted } = await deliver(event());

    expect(getHandle).toHaveBeenCalledWith(JOB_ID);
    expect(signal).toHaveBeenCalledWith('analysisJobEnded', DONE);
    expect(deleted.map((c) => c.input)).toEqual([
      { QueueUrl: QUEUE_URL, ReceiptHandle: 'r1' },
    ]);
  });

  it('deletes the message of a run that already ended', async () => {
    const { deleted } = await deliver(
      event(),
      vi.fn(async () => {
        throw new WorkflowNotFoundError('gone', JOB_ID, undefined);
      }),
    );

    expect(deleted).toHaveLength(1);
  });

  it('keeps the message when Temporal is unreachable, so SQS redelivers it', async () => {
    const { deleted } = await deliver(
      event(),
      vi.fn(async () => {
        throw new Error('unavailable');
      }),
    );

    expect(deleted).toEqual([]);
  });

  it('deletes a message it cannot read, without signalling', async () => {
    const { signal, deleted } = await deliver('nope');

    expect(signal).not.toHaveBeenCalled();
    expect(deleted).toHaveLength(1);
  });

  it('never polls with captions off', async () => {
    const { sent } = await deliver(event(), undefined, false);

    expect(sent).toEqual([]);
  });
});
