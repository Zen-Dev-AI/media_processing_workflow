import { z } from 'zod';

// Uploads go from the browser straight to object storage with a signed POST.
// See openspec/changes/add-media-upload-ingestion/design.md (D4, D5, D12).

/** Largest file a client may upload (500 MiB). The web form checks it too. */
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

export const UPLOAD_FILENAME_MAX_LENGTH = 255;

/** Audio or video MIME types only, e.g. `video/mp4`, `audio/x-m4a`. */
export const UPLOAD_CONTENT_TYPE_PATTERN = /^(audio|video)\/[a-z0-9.+-]+$/;

export function isSupportedUploadContentType(contentType: string): boolean {
  return UPLOAD_CONTENT_TYPE_PATTERN.test(contentType);
}

export const CreateUploadRequestSchema = z.object({
  filename: z.string().trim().min(1).max(UPLOAD_FILENAME_MAX_LENGTH),
  contentType: z.string().regex(UPLOAD_CONTENT_TYPE_PATTERN, {
    error: 'Only audio and video files are accepted',
  }),
  sizeBytes: z.int().min(1).max(MAX_UPLOAD_BYTES),
});
export type CreateUploadRequest = z.infer<typeof CreateUploadRequestSchema>;

export const CreateUploadResponseSchema = z.object({
  /** The id the job will get once the upload finishes. */
  jobId: z.uuid(),
  /** Post `fields` first and the file last, as a multipart form, to `url`. */
  upload: z.object({
    url: z.url(),
    fields: z.record(z.string(), z.string()),
  }),
  expiresAt: z.iso.datetime(),
});
export type CreateUploadResponse = z.infer<typeof CreateUploadResponseSchema>;

/** Summary of what ffprobe found in a job's source file. */
export const MediaMetadataSchema = z.object({
  container: z.object({
    /** ffprobe's format name, e.g. `mov,mp4,m4a,3gp,3g2,mj2`. */
    formatName: z.string().min(1),
    durationSeconds: z.number().nonnegative().nullable(),
    /** Overall bit rate in bits per second. */
    bitRate: z.int().nonnegative().nullable(),
  }),
  /** First video stream (cover art excluded), or null for audio-only files. */
  video: z
    .object({
      codec: z.string().min(1),
      width: z.int().positive(),
      height: z.int().positive(),
      /** Average frames per second, rounded to 3 decimals. */
      frameRate: z.number().positive().nullable(),
    })
    .nullable(),
  /** First audio stream, or null when there is none. */
  audio: z
    .object({
      codec: z.string().min(1),
      channels: z.int().positive(),
      sampleRate: z.int().positive(),
    })
    .nullable(),
});
export type MediaMetadata = z.infer<typeof MediaMetadataSchema>;

// Object keys. They never contain the user's filename (that travels as
// object metadata), so they need no escaping and cannot collide.
const UPLOAD_KEY_PREFIX = 'uploads/';

/** Key of an upload in the landing (`ingest`) bucket. */
export function uploadKey(jobId: string): string {
  return `${UPLOAD_KEY_PREFIX}${jobId}`;
}

/** Key of a job's source file in the long-term (`media`) bucket. */
export function sourceKey(jobId: string): string {
  return `jobs/${jobId}/source`;
}

/**
 * The job id of a landing-bucket key, or null when the key was not created
 * by an upload permission (anything but `uploads/<uuid>`).
 */
export function parseUploadKey(key: string): string | null {
  if (!key.startsWith(UPLOAD_KEY_PREFIX)) {
    return null;
  }
  const result = z.uuid().safeParse(key.slice(UPLOAD_KEY_PREFIX.length));
  return result.success ? result.data : null;
}
