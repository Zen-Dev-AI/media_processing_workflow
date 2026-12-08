import type { MediaMetadata } from '@repo/contracts/uploads';

// Reading media metadata, as activities see it (design D3, D9).
// FfprobeMediaProbe is the implementation.

export const MEDIA_PROBE = Symbol('MEDIA_PROBE');

export interface MediaProbe {
  /**
   * Reads the container and first audio and video streams of the file at
   * `url` (a signed GET URL).
   * @throws UnsupportedMediaError when the file is not audio or video.
   */
  probe(url: string): Promise<MediaMetadata>;
}

export const UNSUPPORTED_MEDIA_MESSAGE =
  'Unsupported media: no audio or video stream found';

/**
 * The file is not audio or video, so retrying cannot help. MediaActivities
 * turns it into a non-retryable failure of type `UnsupportedMedia`.
 */
export class UnsupportedMediaError extends Error {
  override readonly name = 'UnsupportedMedia';

  constructor() {
    super(UNSUPPORTED_MEDIA_MESSAGE);
  }
}
