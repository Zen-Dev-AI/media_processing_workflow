import { Inject, Injectable, Logger } from '@nestjs/common';
import type { MediaMetadata } from '@repo/contracts/uploads';
import { ApplicationFailure } from '@temporalio/common';
import {
  MEDIA_PROBE,
  type MediaProbe,
  UnsupportedMediaError,
} from '../probe/media-probe.js';
import {
  MEDIA_STORAGE,
  type MediaStorage,
  SourceMissingError,
} from '../storage/media-storage.js';
import type { MediaActivitiesApi } from './activities.js';

/**
 * Media steps of processJob (design D8). Failures that retrying cannot fix
 * (`SourceMissing`, `UnsupportedMedia`) become non-retryable Temporal
 * failures here, so the job fails on the first attempt. Every other error is
 * passed through and retried by the workflow's retry policy.
 */
@Injectable()
export class MediaActivities implements MediaActivitiesApi {
  private readonly logger = new Logger(MediaActivities.name);

  constructor(
    @Inject(MEDIA_STORAGE) private readonly storage: MediaStorage,
    @Inject(MEDIA_PROBE) private readonly probe: MediaProbe,
  ) {}

  async promoteSource(jobId: string): Promise<void> {
    try {
      await this.storage.promoteSource(jobId);
    } catch (err) {
      throw toActivityError(err);
    }
  }

  async probeMedia(jobId: string): Promise<MediaMetadata> {
    let metadata: MediaMetadata;
    try {
      const url = await this.storage.createReadUrl(jobId);
      metadata = await this.probe.probe(url);
    } catch (err) {
      throw toActivityError(err);
    }
    this.logger.log(
      `Job ${jobId}: ${metadata.container.formatName}` +
        `, video ${metadata.video?.codec ?? 'none'}` +
        `, audio ${metadata.audio?.codec ?? 'none'}`,
    );
    return metadata;
  }
}

/** Permanent errors become non-retryable failures typed by the error name. */
function toActivityError(err: unknown): unknown {
  if (
    err instanceof SourceMissingError ||
    err instanceof UnsupportedMediaError
  ) {
    return ApplicationFailure.create({
      message: err.message,
      type: err.name,
      nonRetryable: true,
    });
  }
  return err;
}
