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

// A job's outputs, all under `jobs/<id>/outputs/` so IAM can grant the API
// read access to outputs but not to sources
// (openspec/changes/add-processing-pipeline/design.md, D2).

/** Prefix of every output of a job, ending in `/`. */
export function outputsPrefix(jobId: string): string {
  return `jobs/${jobId}/outputs/`;
}

export function thumbnailKey(jobId: string): string {
  return `${outputsPrefix(jobId)}thumbnail.jpg`;
}

export function previewKey(jobId: string): string {
  return `${outputsPrefix(jobId)}preview.mp4`;
}

export function hlsMasterPlaylistKey(jobId: string): string {
  return `${outputsPrefix(jobId)}hls/master.m3u8`;
}

/** WebVTT subtitles of the job's speech. */
export function captionsKey(jobId: string): string {
  return `${outputsPrefix(jobId)}captions.vtt`;
}

/**
 * Where Transcribe writes its own files, ending in `/`. Outside `outputs/`,
 * so the API can't read them (add-captions D4).
 */
export function transcribeOutputPrefix(jobId: string): string {
  return `jobs/${jobId}/analysis/transcribe/`;
}

/** Folder of one HLS rendition (e.g. `360p`), ending in `/`; its segments live here. */
export function hlsRenditionPrefix(jobId: string, rendition: string): string {
  return `${outputsPrefix(jobId)}hls/${rendition}/`;
}

export function hlsRenditionPlaylistKey(
  jobId: string,
  rendition: string,
): string {
  return `${hlsRenditionPrefix(jobId, rendition)}index.m3u8`;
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

// Upload events that failed on every attempt are set aside in the dead-letter
// queue; they can be listed and moved back (design D11).

/** Most set-aside events a listing returns. */
export const SET_ASIDE_EVENTS_LIST_MAX = 10;

export const SetAsideEventSchema = z.object({
  messageId: z.string().min(1),
  /** The upload the event refers to, or null when the event cannot be read. */
  uploadKey: z.string().min(1).nullable(),
  firstReceivedAt: z.iso.datetime(),
  /** Times the event was received, including views of this listing. */
  receiveCount: z.int().nonnegative(),
});
export type SetAsideEvent = z.infer<typeof SetAsideEventSchema>;

export const MOVE_STATUSES = [
  'running',
  'completed',
  'cancelling',
  'cancelled',
  'failed',
] as const;
export const MoveStatusSchema = z.enum(MOVE_STATUSES);
export type MoveStatus = z.infer<typeof MoveStatusSchema>;

/** `GET /ingestion/set-aside-events`. */
export const SetAsideEventsResponseSchema = z.object({
  /** Approximate number of events in the dead-letter queue. */
  count: z.int().nonnegative(),
  events: z.array(SetAsideEventSchema).max(SET_ASIDE_EVENTS_LIST_MAX),
  /** The latest move back to the upload event queue, or null if none. */
  move: z
    .object({
      status: MoveStatusSchema,
      movedCount: z.int().nonnegative(),
    })
    .nullable(),
});
export type SetAsideEventsResponse = z.infer<
  typeof SetAsideEventsResponseSchema
>;
