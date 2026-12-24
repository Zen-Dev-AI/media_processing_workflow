import { spawn } from 'node:child_process';
import { join } from 'node:path';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AUDIO_BITRATE, type HlsRendition } from '@repo/contracts/steps';
import type { MediaMetadata } from '@repo/contracts/uploads';
import type { EnvConfig } from '../config/env.schema.js';
import {
  ACCEPTED_FORMAT_ARGS,
  isAcceptedFormat,
} from '../probe/accepted-formats.js';
import {
  UNACCEPTED_FORMAT_MESSAGE,
  UnsupportedMediaError,
} from '../probe/media-probe.js';
import { FfmpegProgressParser } from './ffmpeg-progress.js';
import {
  type MediaTranscoder,
  MediaToolsMissingError,
  THUMBNAIL_FAILED_MESSAGE,
  type TranscodeOptions,
  TRANSCODE_FAILED_MESSAGE,
} from './media-transcoder.js';

/** Seconds between forced key frames, and so the HLS segment length. */
const HLS_SEGMENT_SECONDS = 6;
/** stderr lines kept for the log when FFmpeg fails. */
const STDERR_TAIL_LINES = 15;

/**
 * Makes outputs by running FFmpeg (add-processing-pipeline design D5). The
 * thumbnail reads a short-lived signed URL of the source; transcodes read a
 * local copy the activity downloaded first, since they can outlast any
 * signed URL (harden-for-growth D3). Outputs go to a local file or folder,
 * which the activity then uploads.
 */
@Injectable()
export class FfmpegMediaTranscoder
  implements MediaTranscoder, OnApplicationBootstrap
{
  private readonly logger = new Logger(FfmpegMediaTranscoder.name);
  private readonly ffmpegPath: string;

  constructor(config: ConfigService<EnvConfig, true>) {
    this.ffmpegPath = config.get('FFMPEG_PATH', { infer: true });
  }

  /** Fails startup, not the first job, when ffmpeg is missing. */
  async onApplicationBootstrap(): Promise<void> {
    let version = '';
    try {
      await this.run(['-version'], {
        failureMessage: 'ffmpeg -version failed',
        onStdout: (chunk) => (version += chunk),
      });
    } catch {
      throw new Error(
        `ffmpeg not found at "${this.ffmpegPath}": install FFmpeg or set FFMPEG_PATH`,
      );
    }
    this.logger.log(`Using ${version.split(/\r?\n/, 1)[0]}`);
  }

  async thumbnail(
    sourceUrl: string,
    outFile: string,
    metadata: MediaMetadata,
    options: Pick<TranscodeOptions, 'signal'> = {},
  ): Promise<void> {
    // One frame at 10% of the way in, past any fade from black.
    const at = (metadata.container.durationSeconds ?? 0) * 0.1;
    await this.run(
      [
        ...urlInputArgs(sourceUrl, metadata, at),
        '-map',
        '0:V:0',
        '-frames:v',
        '1',
        '-vf',
        "scale='min(640,iw)':-2",
        '-q:v',
        '3',
        '-f',
        'image2',
        outFile,
      ],
      { failureMessage: THUMBNAIL_FAILED_MESSAGE, signal: options.signal },
    );
  }

  async preview(
    sourceFile: string,
    outFile: string,
    metadata: MediaMetadata,
    options: TranscodeOptions = {},
  ): Promise<void> {
    const audio = ['-c:a', 'aac', '-b:a', String(AUDIO_BITRATE)];
    const args = metadata.video
      ? [
          '-map',
          '0:V:0',
          '-map',
          '0:a:0?',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '23',
          '-vf',
          scaleToHeight(720),
          '-pix_fmt',
          'yuv420p',
          ...audio,
        ]
      : ['-vn', '-map', '0:a:0', ...audio];
    await this.run(
      [
        ...fileInputArgs(sourceFile, metadata),
        ...args,
        '-movflags',
        '+faststart',
        '-f',
        'mp4',
        ...progressArgs(),
        outFile,
      ],
      this.transcodeRun(metadata, options),
    );
  }

  async hlsRendition(
    sourceFile: string,
    outDir: string,
    rendition: HlsRendition,
    metadata: MediaMetadata,
    options: TranscodeOptions = {},
  ): Promise<void> {
    const bitrate = rendition.videoBitrate;
    await this.run(
      [
        ...fileInputArgs(sourceFile, metadata),
        '-map',
        '0:V:0',
        '-map',
        '0:a:0?',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-b:v',
        String(bitrate),
        '-maxrate',
        String(Math.round(bitrate * 1.07)),
        '-bufsize',
        String(Math.round(bitrate * 1.5)),
        '-vf',
        scaleToHeight(rendition.height),
        '-pix_fmt',
        'yuv420p',
        // Key frames on segment boundaries, so every segment starts cleanly.
        '-force_key_frames',
        `expr:gte(t,n_forced*${HLS_SEGMENT_SECONDS})`,
        '-c:a',
        'aac',
        '-b:a',
        String(AUDIO_BITRATE),
        '-f',
        'hls',
        '-hls_time',
        String(HLS_SEGMENT_SECONDS),
        '-hls_playlist_type',
        'vod',
        '-hls_segment_filename',
        join(outDir, 'segment_%05d.ts'),
        ...progressArgs(),
        join(outDir, 'index.m3u8'),
      ],
      this.transcodeRun(metadata, options),
    );
  }

  private transcodeRun(metadata: MediaMetadata, options: TranscodeOptions) {
    const parser = options.onProgress
      ? new FfmpegProgressParser(
          metadata.container.durationSeconds,
          options.onProgress,
        )
      : undefined;
    return {
      failureMessage: TRANSCODE_FAILED_MESSAGE,
      signal: options.signal,
      onStdout: parser ? (chunk: string) => parser.write(chunk) : undefined,
    };
  }

  /**
   * Runs ffmpeg without a shell, so the URL is never shell-interpreted. A
   * non-zero exit is a retryable error with a short message; the stderr tail
   * goes to the log only (it may name the signed URL).
   */
  protected run(
    args: string[],
    opts: {
      failureMessage: string;
      signal?: AbortSignal;
      onStdout?: (chunk: string) => void;
    },
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.ffmpegPath, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        signal: opts.signal,
      });
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => opts.onStdout?.(chunk));
      child.stderr.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-8_000);
      });
      child.on('error', (err: NodeJS.ErrnoException) => {
        reject(
          err.code === 'ENOENT'
            ? new MediaToolsMissingError()
            : err.name === 'AbortError'
              ? err
              : new Error(opts.failureMessage),
        );
      });
      child.on('close', (code) => {
        if (code === 0) {
          resolve();
          return;
        }
        const tail = stderr
          .replace(/https?:\/\/\S+/g, '<source>')
          .split(/\r?\n/)
          .filter((line) => line.trim())
          .slice(-STDERR_TAIL_LINES)
          .join('\n');
        this.logger.warn(
          `ffmpeg exited with code ${code}: ${opts.failureMessage}\n${tail}`,
        );
        reject(new Error(opts.failureMessage));
      });
    });
  }
}

/**
 * Input options: quiet, overwrite, only the given protocols, only accepted
 * formats, and only the demuxer ffprobe found. A crafted file (e.g. a
 * playlist or concat list) must not make ffmpeg open other files or URLs.
 * They apply to the input only.
 * @throws UnsupportedMediaError when the source was probed as a format that
 * is not accepted, so ffmpeg never starts.
 */
function inputArgs(
  source: string,
  metadata: MediaMetadata,
  protocols: string,
  seekSeconds?: number,
): string[] {
  if (!isAcceptedFormat(metadata.container.formatName)) {
    throw new UnsupportedMediaError(UNACCEPTED_FORMAT_MESSAGE);
  }
  return [
    '-v',
    'error',
    '-y',
    '-protocol_whitelist',
    protocols,
    ...ACCEPTED_FORMAT_ARGS,
    // ffprobe's format name is the demuxer's own name, e.g.
    // `mov,mp4,m4a,3gp,3g2,mj2`, which `-f` accepts as is.
    '-f',
    metadata.container.formatName,
    ...(seekSeconds ? ['-ss', seekSeconds.toFixed(3)] : []),
    '-i',
    source,
  ];
}

/** A signed URL of the source, for short runs such as the thumbnail. */
function urlInputArgs(
  sourceUrl: string,
  metadata: MediaMetadata,
  seekSeconds?: number,
): string[] {
  return inputArgs(sourceUrl, metadata, 'http,https,tcp,tls', seekSeconds);
}

/** A local copy of the source, for transcodes (harden-for-growth D3). */
function fileInputArgs(sourceFile: string, metadata: MediaMetadata): string[] {
  return inputArgs(sourceFile, metadata, 'file');
}

function progressArgs(): string[] {
  return ['-nostats', '-progress', 'pipe:1'];
}

/** An even height of at most `height`, never upscaled; width keeps the aspect. */
function scaleToHeight(height: number): string {
  return `scale=-2:'trunc(min(${height},ih)/2)*2'`;
}
