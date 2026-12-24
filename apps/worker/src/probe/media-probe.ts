import type { MediaMetadata } from '@repo/contracts/uploads';

// Reading media metadata, as activities see it (design D3, D9).
// FfprobeMediaProbe is the implementation.

export const MEDIA_PROBE = Symbol('MEDIA_PROBE');

export interface MediaProbe {
  /**
   * Reads the container and first audio and video streams of the file at
   * `url` (a signed GET URL).
   * @throws UnsupportedMediaError when the file is not audio or video, or not
   * in an accepted format.
   */
  probe(url: string): Promise<MediaMetadata>;
}

export const UNSUPPORTED_MEDIA_MESSAGE =
  'Unsupported media: no audio or video stream found';
export const UNACCEPTED_FORMAT_MESSAGE =
  'Unsupported media: this file format is not accepted';

/**
 * The file is not audio or video, or not in an accepted format, so retrying
 * cannot help. Activities turn it into a non-retryable failure of type
 * `UnsupportedMedia`.
 */
export class UnsupportedMediaError extends Error {
  override readonly name = 'UnsupportedMedia';

  constructor(message = UNSUPPORTED_MEDIA_MESSAGE) {
    super(message);
  }
}
