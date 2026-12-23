import {
  ConflictException,
  DeleteTranscriptionJobCommand,
  GetTranscriptionJobCommand,
  StartTranscriptionJobCommand,
  TranscribeClient,
} from '@aws-sdk/client-transcribe';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TRANSCRIBE_CLIENT } from '../aws/analysis-clients.module.js';
import type { EnvConfig } from '../config/env.schema.js';
import type {
  SpeechTranscriber,
  Transcription,
  TranscriptionRequest,
} from './speech-transcriber.js';

const FALLBACK_REASON = 'Transcription failed';

/**
 * Amazon Transcribe (add-captions D1, D7). It reads and writes S3 with this
 * worker's own access, so it needs no role.
 */
@Injectable()
export class TranscribeSpeechTranscriber implements SpeechTranscriber {
  private readonly bucket: string;

  constructor(
    @Inject(TRANSCRIBE_CLIENT) private readonly transcribe: TranscribeClient,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.bucket = config.get('MEDIA_BUCKET', { infer: true });
  }

  async start(request: TranscriptionRequest): Promise<void> {
    try {
      await this.transcribe.send(
        new StartTranscriptionJobCommand({
          TranscriptionJobName: request.name,
          IdentifyLanguage: true,
          Media: { MediaFileUri: `s3://${this.bucket}/${request.inputKey}` },
          OutputBucketName: this.bucket,
          OutputKey: request.outputPrefix,
          Subtitles: { Formats: ['vtt'] },
        }),
      );
    } catch (err) {
      // The name is taken: an earlier attempt started it (D4).
      if (err instanceof ConflictException) return;
      throw err;
    }
  }

  async describe(name: string): Promise<Transcription | null> {
    let job;
    try {
      ({ TranscriptionJob: job } = await this.transcribe.send(
        new GetTranscriptionJobCommand({ TranscriptionJobName: name }),
      ));
    } catch (err) {
      if (isNoSuchJob(err)) return null;
      throw err;
    }
    if (job?.TranscriptionJobStatus === 'FAILED') {
      return {
        status: 'failed',
        failureReason: job.FailureReason ?? FALLBACK_REASON,
      };
    }
    if (job?.TranscriptionJobStatus !== 'COMPLETED') {
      return { status: 'running' };
    }
    const uri = job.Subtitles?.SubtitleFileUris?.[0];
    if (!uri) {
      return { status: 'failed', failureReason: 'No subtitles were made' };
    }
    return {
      status: 'completed',
      subtitleKey: this.keyOf(uri),
      // `und` is the standard tag for an undetermined language.
      language: job.LanguageCode ?? 'und',
    };
  }

  async delete(name: string): Promise<void> {
    try {
      await this.transcribe.send(
        new DeleteTranscriptionJobCommand({ TranscriptionJobName: name }),
      );
    } catch (err) {
      if (!isNoSuchJob(err)) throw err;
    }
  }

  /** `https://s3.<region>.amazonaws.com/<bucket>/<key>` -> `<key>`. */
  private keyOf(uri: string): string {
    const path = decodeURIComponent(new URL(uri).pathname);
    const prefix = `/${this.bucket}/`;
    if (!path.startsWith(prefix)) {
      throw new Error('Subtitles were stored outside the media bucket');
    }
    return path.slice(prefix.length);
  }
}

/** Transcribe answers an unknown name with a 400, not a 404. */
function isNoSuchJob(err: unknown): boolean {
  const e = err as { name?: string; message?: string };
  return (
    e?.name === 'NotFoundException' ||
    (e?.name === 'BadRequestException' &&
      /couldn['’]t be found/i.test(e.message ?? ''))
  );
}
