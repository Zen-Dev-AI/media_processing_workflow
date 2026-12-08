// Object storage as the worker sees it (design D3, D8). Activities depend on
// this interface; S3MediaStorage is the S3 (LocalStack or AWS) implementation.

export const MEDIA_STORAGE = Symbol('MEDIA_STORAGE');

export interface MediaStorage {
  /**
   * Moves a job's upload from the landing bucket to its long-term source key.
   * Safe to repeat: succeeds if the source is already in place.
   * @throws SourceMissingError when neither the upload nor the source exists.
   */
  promoteSource(jobId: string): Promise<void>;
  /** A short-lived signed GET URL for a job's source file. */
  createReadUrl(jobId: string): Promise<string>;
}

export const SOURCE_MISSING_MESSAGE = 'Uploaded file is no longer available';

/**
 * Neither the upload nor the promoted source exists, so retrying cannot help.
 * MediaActivities turns it into a non-retryable failure of type
 * `SourceMissing`.
 */
export class SourceMissingError extends Error {
  override readonly name = 'SourceMissing';

  constructor() {
    super(SOURCE_MISSING_MESSAGE);
  }
}
