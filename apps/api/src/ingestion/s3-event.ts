import { z } from 'zod';

// S3 event notifications as delivered to SQS. Only the fields we use are
// validated; everything else is ignored (design D6). Shape verified in the
// add-media-upload-ingestion spike (design D15) and on the AWS dev stage.
const S3EventRecordSchema = z.object({
  eventName: z.string(),
  s3: z.object({
    bucket: z.object({ name: z.string().min(1) }),
    object: z.object({
      key: z.string().min(1),
      size: z.number().int().nonnegative().optional(),
    }),
  }),
});

const S3EventSchema = z.object({
  Records: z.array(S3EventRecordSchema),
});

// Sent once when a bucket notification is configured.
const S3TestEventSchema = z.object({ Event: z.literal('s3:TestEvent') });

/** An "object created" record, with its key already decoded. */
export interface ObjectCreatedRecord {
  bucket: string;
  key: string;
}

export type ParsedS3Message =
  | { kind: 'objects-created'; records: ObjectCreatedRecord[] }
  | { kind: 'test-event' }
  | { kind: 'invalid'; reason: string };

/**
 * Parses an SQS message body holding an S3 event. Never throws: a body that
 * cannot be handled is reported as `invalid` so the caller can drop it.
 */
export function parseS3Message(body: string): ParsedS3Message {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { kind: 'invalid', reason: 'body is not JSON' };
  }

  if (S3TestEventSchema.safeParse(json).success) {
    return { kind: 'test-event' };
  }

  const event = S3EventSchema.safeParse(json);
  if (!event.success) {
    return { kind: 'invalid', reason: 'body is not an S3 event' };
  }

  return {
    kind: 'objects-created',
    records: event.data.Records.filter((r) =>
      r.eventName.startsWith('ObjectCreated:'),
    ).map((r) => ({
      bucket: r.s3.bucket.name,
      key: decodeS3EventKey(r.s3.object.key),
    })),
  };
}

/** S3 URL-encodes keys in events, with `+` for spaces. */
export function decodeS3EventKey(key: string): string {
  try {
    return decodeURIComponent(key.replace(/\+/g, ' '));
  } catch {
    return key;
  }
}
