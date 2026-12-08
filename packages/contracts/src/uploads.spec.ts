import { describe, expect, it } from 'vitest';
import {
  CreateUploadRequestSchema,
  MAX_UPLOAD_BYTES,
  parseUploadKey,
  sourceKey,
  uploadKey,
} from './uploads.js';

const JOB_ID = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';

const valid = {
  filename: 'clip.mp4',
  contentType: 'video/mp4',
  sizeBytes: 1024,
};

describe('CreateUploadRequestSchema', () => {
  it.each(['video/mp4', 'video/quicktime', 'audio/mpeg', 'audio/x-m4a'])(
    'accepts content type %s',
    (contentType) => {
      expect(
        CreateUploadRequestSchema.safeParse({ ...valid, contentType }).success,
      ).toBe(true);
    },
  );

  it.each([
    'application/pdf',
    'image/png',
    'video',
    'text/plain',
    'video/',
    '',
  ])('rejects content type "%s"', (contentType) => {
    expect(
      CreateUploadRequestSchema.safeParse({ ...valid, contentType }).success,
    ).toBe(false);
  });

  it('accepts sizes from 1 byte to MAX_UPLOAD_BYTES', () => {
    for (const sizeBytes of [1, MAX_UPLOAD_BYTES]) {
      expect(
        CreateUploadRequestSchema.safeParse({ ...valid, sizeBytes }).success,
      ).toBe(true);
    }
  });

  it.each([0, -1, MAX_UPLOAD_BYTES + 1, 1.5])(
    'rejects size %s',
    (sizeBytes) => {
      expect(
        CreateUploadRequestSchema.safeParse({ ...valid, sizeBytes }).success,
      ).toBe(false);
    },
  );

  it('rejects an empty or blank filename', () => {
    for (const filename of ['', '   ']) {
      expect(
        CreateUploadRequestSchema.safeParse({ ...valid, filename }).success,
      ).toBe(false);
    }
  });

  it('accepts a 255-character filename and rejects 256', () => {
    const ok = CreateUploadRequestSchema.safeParse({
      ...valid,
      filename: 'a'.repeat(255),
    });
    const tooLong = CreateUploadRequestSchema.safeParse({
      ...valid,
      filename: 'a'.repeat(256),
    });
    expect(ok.success).toBe(true);
    expect(tooLong.success).toBe(false);
  });

  it('trims the filename', () => {
    const parsed = CreateUploadRequestSchema.parse({
      ...valid,
      filename: '  my clip.mp4 ',
    });
    expect(parsed.filename).toBe('my clip.mp4');
  });
});

describe('object keys', () => {
  it('builds the upload and source keys from the job id', () => {
    expect(uploadKey(JOB_ID)).toBe(`uploads/${JOB_ID}`);
    expect(sourceKey(JOB_ID)).toBe(`jobs/${JOB_ID}/source`);
  });

  it('parses the job id back from an upload key', () => {
    expect(parseUploadKey(uploadKey(JOB_ID))).toBe(JOB_ID);
  });

  it.each([
    'uploads/not-a-uuid',
    `uploads/${JOB_ID}/extra`,
    `other/${JOB_ID}`,
    JOB_ID,
    'uploads/',
    sourceKey(JOB_ID),
  ])('rejects key "%s"', (key) => {
    expect(parseUploadKey(key)).toBeNull();
  });
});
