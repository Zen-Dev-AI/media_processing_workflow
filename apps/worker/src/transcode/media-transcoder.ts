import type { HlsRendition } from '@repo/contracts/steps';
import type { MediaMetadata } from '@repo/contracts/uploads';

// Making a job's outputs, as activities see it (add-processing-pipeline
// design D5). FfmpegMediaTranscoder is the implementation.

export const MEDIA_TRANSCODER = Symbol('MEDIA_TRANSCODER');

export interface TranscodeOptions {
  /**
   * Called each time the transcode has advanced, with the percentage done,
   * 0-100, or null when it can't be worked out (no known duration). Not
   * called while it is stuck.
   */
  onProgress?: (percent: number | null) => void;
  /** Stops the transcode, e.g. when Temporal cancels the activity. */
  signal?: AbortSignal;
}

export interface MediaTranscoder {
  /**
   * A JPEG of one frame, at most 640 wide, read from a signed URL of the
   * source. Video sources only.
   */
  thumbnail(
    sourceUrl: string,
    outFile: string,
    metadata: MediaMetadata,
    options?: Pick<TranscodeOptions, 'signal'>,
  ): Promise<void>;
  /**
   * A browser-playable MP4: H.264/AAC at most 720 high, or AAC only when
   * the source has no video. Reads a local copy of the source.
   */
  preview(
    sourceFile: string,
    outFile: string,
    metadata: MediaMetadata,
    options?: TranscodeOptions,
  ): Promise<void>;
  /**
   * One HLS rendition in `outDir`: `index.m3u8` (VOD) and MPEG-TS segments
   * `segment_00000.ts`, ... Video sources only; never upscaled. Reads a
   * local copy of the source.
   */
  hlsRendition(
    sourceFile: string,
    outDir: string,
    rendition: HlsRendition,
    metadata: MediaMetadata,
    options?: TranscodeOptions,
  ): Promise<void>;
}

export const TRANSCODE_FAILED_MESSAGE = 'Transcoding failed';
export const THUMBNAIL_FAILED_MESSAGE = 'Could not create the thumbnail';
export const MEDIA_TOOLS_MISSING_MESSAGE =
  'Media tools are not available on the worker';

/**
 * The FFmpeg binary is missing, so retrying on this worker cannot help.
 * Activities turn it into a non-retryable failure of type
 * `MediaToolsMissing`.
 */
export class MediaToolsMissingError extends Error {
  override readonly name = 'MediaToolsMissing';

  constructor() {
    super(MEDIA_TOOLS_MISSING_MESSAGE);
  }
}

/** Width and height of a rendition of `metadata`'s video, as FFmpeg scales it. */
export function renditionSize(
  metadata: MediaMetadata,
  targetHeight: number,
): { width: number; height: number } | null {
  const video = metadata.video;
  if (!video) return null;
  // scale=-2:'trunc(min(H,ih)/2)*2': an even height, never upscaled, and the
  // width keeps the aspect ratio, rounded to the nearest even number.
  const height = Math.floor(Math.min(targetHeight, video.height) / 2) * 2;
  const width = Math.round((height * video.width) / video.height / 2) * 2;
  return { width, height };
}
