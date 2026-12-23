// Speech to text as the worker sees it (add-captions D2, D4). Activities
// depend on this interface; TranscribeSpeechTranscriber is the AWS one.

export const SPEECH_TRANSCRIBER = Symbol('SPEECH_TRANSCRIBER');

export interface TranscriptionRequest {
  /** The service job's name. Starting the same name twice starts one job. */
  name: string;
  /** Key of the media to transcribe, in the long-term bucket. */
  inputKey: string;
  /** Where the service writes its files, ending in `/`. */
  outputPrefix: string;
}

export type Transcription =
  | { status: 'running' }
  | { status: 'failed'; failureReason: string }
  | {
      status: 'completed';
      /** Key of the WebVTT file, in the long-term bucket. */
      subtitleKey: string;
      /** Detected language tag, e.g. `en-US`. */
      language: string;
    };

export interface SpeechTranscriber {
  /** Starts a job and returns at once. Safe to repeat. */
  start(request: TranscriptionRequest): Promise<void>;
  /** The job as it is now, or null when there is no such job. */
  describe(name: string): Promise<Transcription | null>;
  /** Removes the job from the service; its files stay. Safe to repeat. */
  delete(name: string): Promise<void>;
}
