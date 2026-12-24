import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AUDIO_BITRATE,
  HLS_RENDITIONS,
  type HlsRendition,
  type StepName,
} from '@repo/contracts/steps';
import {
  hlsMasterPlaylistKey,
  type MediaMetadata,
  previewKey,
  thumbnailKey,
} from '@repo/contracts/uploads';
import { Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import { UnsupportedMediaError } from '../probe/media-probe.js';
import { StepRecorder } from '../steps/step-recorder.js';
import {
  HLS_PLAYLIST_CONTENT_TYPE,
  MEDIA_STORAGE,
  type MediaStorage,
  type TransferOptions,
} from '../storage/media-storage.js';
import {
  MEDIA_TRANSCODER,
  type MediaTranscoder,
  MediaToolsMissingError,
  renditionSize,
  THUMBNAIL_FAILED_MESSAGE,
  TRANSCODE_FAILED_MESSAGE,
} from '../transcode/media-transcoder.js';
import type {
  OutputActivitiesApi,
  StepActivityOptions,
  StepAttempt,
} from './activities.js';
import { progressHeartbeat } from './heartbeat.js';
import { withWorkDir } from './work-dir.js';

/** How often the thumbnail heartbeats; it has no progress to report. */
export const THUMBNAIL_HEARTBEAT_INTERVAL_MS = 5_000;
/** Progress is written to the step at most this often (spec: every 5 s). */
export const PROGRESS_WRITE_INTERVAL_MS = 2_000;

export const STORE_FAILED_MESSAGE = 'Could not store the output';

/**
 * The output steps of processJob (add-processing-pipeline design D5). Each
 * attempt runs inside StepRecorder, works in its own temp folder (removed
 * afterwards, success or not), and uploads what FFmpeg made. Transcodes
 * download the source into that folder first (harden-for-growth D3). They
 * heartbeat only while they advance, so Temporal notices a stalled step as
 * well as a dead worker within the heartbeat timeout.
 */
@Injectable()
export class OutputActivities implements OutputActivitiesApi {
  private readonly logger = new Logger(OutputActivities.name);

  constructor(
    @Inject(MEDIA_STORAGE) private readonly storage: MediaStorage,
    @Inject(MEDIA_TRANSCODER) private readonly transcoder: MediaTranscoder,
    private readonly steps: StepRecorder,
  ) {}

  async createThumbnail(
    jobId: string,
    metadata: MediaMetadata,
    options?: StepActivityOptions,
  ): Promise<StepAttempt> {
    // On a timer: it only says that this worker is alive. A stuck FFmpeg is
    // still ended by the activity's start-to-close timeout.
    const ctx = Context.current();
    const timer = setInterval(
      () => ctx.heartbeat(),
      THUMBNAIL_HEARTBEAT_INTERVAL_MS,
    );
    try {
      return await this.makeThumbnail(jobId, metadata, options);
    } finally {
      clearInterval(timer);
    }
  }

  private makeThumbnail(
    jobId: string,
    metadata: MediaMetadata,
    options?: StepActivityOptions,
  ): Promise<StepAttempt> {
    return this.inWorkDir(jobId, 'thumbnail', options, async (dir, ctx) => {
      const file = join(dir, 'thumbnail.jpg');
      await this.transcode(
        async () =>
          this.transcoder.thumbnail(
            await this.sourceUrl(jobId),
            file,
            metadata,
            {
              signal: ctx.cancellationSignal,
            },
          ),
        THUMBNAIL_FAILED_MESSAGE,
      );
      await this.store(() =>
        this.storage.putOutputFile(thumbnailKey(jobId), file, 'image/jpeg', {
          signal: ctx.cancellationSignal,
        }),
      );
    });
  }

  async createPreview(
    jobId: string,
    metadata: MediaMetadata,
    options?: StepActivityOptions,
  ): Promise<StepAttempt> {
    return this.inWorkDir(jobId, 'preview', options, async (dir, ctx) => {
      const file = join(dir, 'preview.mp4');
      const progress = this.progressReporter(jobId, 'preview', ctx);
      await this.transcode(
        async () =>
          this.transcoder.preview(
            await this.download(
              jobId,
              dir,
              transferOptions(ctx, progress.beat),
            ),
            file,
            metadata,
            { onProgress: progress.report, signal: ctx.cancellationSignal },
          ),
        TRANSCODE_FAILED_MESSAGE,
      );
      await progress.flushed();
      await this.store(() =>
        this.storage.putOutputFile(
          previewKey(jobId),
          file,
          metadata.video ? 'video/mp4' : 'audio/mp4',
          transferOptions(ctx, progress.beat),
        ),
      );
    });
  }

  async createHlsRendition(
    jobId: string,
    renditionName: string,
    metadata: MediaMetadata,
    options?: StepActivityOptions,
  ): Promise<StepAttempt> {
    const rendition = findRendition(renditionName);
    return this.inWorkDir(jobId, rendition.step, options, async (dir, ctx) => {
      const progress = this.progressReporter(jobId, rendition.step, ctx);
      // Its own folder: only the rendition's files get stored.
      const out = join(dir, 'hls');
      await mkdir(out);
      await this.transcode(
        async () =>
          this.transcoder.hlsRendition(
            await this.download(
              jobId,
              dir,
              transferOptions(ctx, progress.beat),
            ),
            out,
            rendition,
            metadata,
            { onProgress: progress.report, signal: ctx.cancellationSignal },
          ),
        TRANSCODE_FAILED_MESSAGE,
      );
      await progress.flushed();
      await this.store(() =>
        this.storage.putHlsRendition(
          jobId,
          rendition.name,
          out,
          transferOptions(ctx, progress.beat),
        ),
      );
    });
  }

  async writeHlsPlaylist(
    jobId: string,
    renditionNames: readonly string[],
    metadata: MediaMetadata,
    options?: StepActivityOptions,
  ): Promise<StepAttempt> {
    const { stepAttempt } = await this.steps.run(
      jobId,
      'hls_playlist',
      { attempt: Context.current().info.attempt, ...options },
      async () => {
        const playlist = masterPlaylist(renditionNames, metadata);
        await this.store(() =>
          this.storage.putOutputText(
            hlsMasterPlaylistKey(jobId),
            playlist,
            HLS_PLAYLIST_CONTENT_TYPE,
          ),
        );
      },
    );
    return stepAttempt;
  }

  private sourceUrl(jobId: string): Promise<string> {
    return this.storage.createReadUrl(jobId);
  }

  /**
   * Downloads the source into the attempt's work folder and returns its
   * path (harden-for-growth D3). Transcodes can run for up to an hour,
   * longer than a signed URL is sure to work.
   */
  private async download(
    jobId: string,
    dir: string,
    options: TransferOptions,
  ): Promise<string> {
    const path = join(dir, 'source');
    await this.storage.downloadSource(jobId, path, options);
    return path;
  }

  /** Runs one attempt of a step in a fresh temp folder, removed afterwards. */
  private async inWorkDir(
    jobId: string,
    step: StepName,
    options: StepActivityOptions | undefined,
    work: (dir: string, ctx: Context) => Promise<void>,
  ): Promise<StepAttempt> {
    const ctx = Context.current();
    const attempt = ctx.info.attempt;
    const run = { attempt, ...options };
    const { stepAttempt } = await this.steps.run(jobId, step, run, () =>
      withWorkDir(jobId, step, attempt, (dir) => work(dir, ctx)),
    );
    return stepAttempt;
  }

  /**
   * `beat` is the step's one heartbeat, for its transfers to call.
   * `report` heartbeats with the percentage and writes it to the step row,
   * less often. A failed progress write is logged, never fatal.
   */
  private progressReporter(jobId: string, step: StepName, ctx: Context) {
    const beat = progressHeartbeat(ctx);
    let lastWrite = 0;
    let writes: Promise<void> = Promise.resolve();
    return {
      beat,
      report: (percent: number | null): void => {
        beat(percent);
        if (percent === null) return;
        const now = Date.now();
        if (now - lastWrite >= PROGRESS_WRITE_INTERVAL_MS && percent < 100) {
          lastWrite = now;
          writes = writes
            .then(() => this.steps.recordProgress(jobId, step, percent))
            .catch((err: unknown) => {
              this.logger.warn(
                `Job ${jobId} ${step}: progress not recorded: ${String(err)}`,
              );
            });
        }
      },
      flushed: (): Promise<void> => writes,
    };
  }

  /**
   * Transcoder errors are already short; a missing binary or a refused
   * format is permanent.
   */
  private async transcode(
    run: () => Promise<void>,
    failureMessage: string,
  ): Promise<void> {
    try {
      await run();
    } catch (err) {
      if (
        err instanceof MediaToolsMissingError ||
        err instanceof UnsupportedMediaError
      ) {
        throw ApplicationFailure.create({
          message: err.message,
          type: err.name,
          nonRetryable: true,
        });
      }
      if (
        err instanceof Error &&
        (err.message === TRANSCODE_FAILED_MESSAGE ||
          err.message === THUMBNAIL_FAILED_MESSAGE)
      ) {
        throw err;
      }
      // Signing or downloading the source, or an abort: keep internals out
      // of the step.
      this.logger.warn(`Transcode failed: ${String(err)}`);
      throw new Error(failureMessage, { cause: err });
    }
  }

  /** Storage errors may name buckets and keys; the step gets a short line. */
  private async store(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (err) {
      this.logger.warn(`Storing an output failed: ${String(err)}`);
      throw new Error(STORE_FAILED_MESSAGE, { cause: err });
    }
  }
}

/** For a download or upload that heartbeats, and stops when cancelled. */
function transferOptions(ctx: Context, beat: () => void): TransferOptions {
  return { signal: ctx.cancellationSignal, onData: () => beat() };
}

function findRendition(name: string): HlsRendition {
  const rendition = HLS_RENDITIONS.find((r) => r.name === name);
  if (!rendition) {
    throw ApplicationFailure.create({
      message: `Unknown HLS rendition ${name}`,
      nonRetryable: true,
    });
  }
  return rendition;
}

/**
 * The HLS master playlist: one entry per rendition that was made, smallest
 * first, each pointing at its own playlist by a relative URI.
 */
export function masterPlaylist(
  renditionNames: readonly string[],
  metadata: MediaMetadata,
): string {
  const renditions = HLS_RENDITIONS.filter((r) =>
    renditionNames.includes(r.name),
  );
  if (renditions.length === 0) {
    throw ApplicationFailure.create({
      message: 'No HLS rendition to list',
      nonRetryable: true,
    });
  }
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3'];
  for (const rendition of renditions) {
    const size = renditionSize(metadata, rendition.height);
    const attributes = [
      `BANDWIDTH=${rendition.videoBitrate + AUDIO_BITRATE}`,
      ...(size ? [`RESOLUTION=${size.width}x${size.height}`] : []),
    ];
    lines.push(
      `#EXT-X-STREAM-INF:${attributes.join(',')}`,
      `${rendition.name}/index.m3u8`,
    );
  }
  return `${lines.join('\n')}\n`;
}
