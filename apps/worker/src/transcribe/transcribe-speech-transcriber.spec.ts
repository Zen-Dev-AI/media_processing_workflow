import {
  BadRequestException,
  ConflictException,
  DeleteTranscriptionJobCommand,
  StartTranscriptionJobCommand,
  TranscribeClient,
  type TranscriptionJob,
} from '@aws-sdk/client-transcribe';
import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import { TranscribeSpeechTranscriber } from './transcribe-speech-transcriber.js';

const config = { get: () => 'media' } as unknown as ConfigService<
  EnvConfig,
  true
>;
const NAME = 'MediaIngestion-dev-captions-1';
const metadata = { $metadata: { httpStatusCode: 400 } };

/** A real client whose `send` is answered here, so nothing leaves the process. */
function create(answer: () => unknown = () => ({})) {
  const client = new TranscribeClient({
    region: 'us-east-1',
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
  });
  const sent: unknown[] = [];
  vi.spyOn(client, 'send').mockImplementation((async (command: unknown) => {
    sent.push(command);
    return answer();
  }) as never);
  return { transcriber: new TranscribeSpeechTranscriber(client, config), sent };
}
const describing = (job: Partial<TranscriptionJob>) =>
  create(() => ({ TranscriptionJob: job })).transcriber.describe(NAME);

const REQUEST = {
  name: NAME,
  inputKey: 'jobs/1/outputs/preview.mp4',
  outputPrefix: 'jobs/1/analysis/transcribe/',
};

describe('TranscribeSpeechTranscriber', () => {
  it('starts a job that identifies the language and makes WebVTT', async () => {
    const { transcriber, sent } = create();

    await transcriber.start(REQUEST);

    expect((sent[0] as StartTranscriptionJobCommand).input).toEqual({
      TranscriptionJobName: NAME,
      IdentifyLanguage: true,
      Media: { MediaFileUri: 's3://media/jobs/1/outputs/preview.mp4' },
      OutputBucketName: 'media',
      OutputKey: 'jobs/1/analysis/transcribe/',
      Subtitles: { Formats: ['vtt'] },
    });
  });

  it('counts a taken name as already started', async () => {
    const { transcriber } = create(() => {
      throw new ConflictException({ message: 'exists', ...metadata });
    });

    await expect(transcriber.start(REQUEST)).resolves.toBeUndefined();
  });

  it('rethrows other start errors so the activity is retried', async () => {
    const { transcriber } = create(() => {
      throw new BadRequestException({ message: 'bad input', ...metadata });
    });

    await expect(transcriber.start(REQUEST)).rejects.toThrow('bad input');
  });

  it.each(['QUEUED', 'IN_PROGRESS'] as const)(
    'reads %s as running',
    async (s) => {
      expect(await describing({ TranscriptionJobStatus: s })).toEqual({
        status: 'running',
      });
    },
  );

  it('reads a failure with its reason', async () => {
    expect(
      await describing({
        TranscriptionJobStatus: 'FAILED',
        FailureReason: 'No speech',
      }),
    ).toEqual({ status: 'failed', failureReason: 'No speech' });
  });

  it('reads a finished job: the key of its subtitles and the language', async () => {
    expect(
      await describing({
        TranscriptionJobStatus: 'COMPLETED',
        LanguageCode: 'en-US',
        Subtitles: {
          SubtitleFileUris: [
            `https://s3.us-east-1.amazonaws.com/media/jobs/1/analysis/transcribe/${NAME}.vtt`,
          ],
        },
      }),
    ).toEqual({
      status: 'completed',
      subtitleKey: `jobs/1/analysis/transcribe/${NAME}.vtt`,
      language: 'en-US',
    });
  });

  it('refuses subtitles in another bucket', async () => {
    await expect(
      describing({
        TranscriptionJobStatus: 'COMPLETED',
        Subtitles: {
          SubtitleFileUris: ['https://s3.us-east-1.amazonaws.com/other/x.vtt'],
        },
      }),
    ).rejects.toThrow('outside the media bucket');
  });

  it('answers null for a job that does not exist, and deletes it quietly', async () => {
    const { transcriber, sent } = create(() => {
      throw new BadRequestException({
        message: "The requested job couldn't be found. Check the job name.",
        ...metadata,
      });
    });

    expect(await transcriber.describe(NAME)).toBeNull();
    await expect(transcriber.delete(NAME)).resolves.toBeUndefined();
    expect(sent[1]).toBeInstanceOf(DeleteTranscriptionJobCommand);
  });
});
