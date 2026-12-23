import { describe, expect, it } from 'vitest';
import {
  CreateUploadRequestSchema,
  hlsMasterPlaylistKey,
  hlsRenditionPlaylistKey,
  hlsRenditionPrefix,
  MAX_UPLOAD_BYTES,
  outputsPrefix,
  parseUploadKey,
  captionsKey,
  previewKey,
  SetAsideEventsResponseSchema,
  sourceKey,
  transcribeOutputPrefix,
  thumbnailKey,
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

describe('output keys', () => {
  it('puts every output under jobs/<id>/outputs/', () => {
    expect(outputsPrefix(JOB_ID)).toBe(`jobs/${JOB_ID}/outputs/`);
    expect(thumbnailKey(JOB_ID)).toBe(`jobs/${JOB_ID}/outputs/thumbnail.jpg`);
    expect(previewKey(JOB_ID)).toBe(`jobs/${JOB_ID}/outputs/preview.mp4`);
    expect(captionsKey(JOB_ID)).toBe(`jobs/${JOB_ID}/outputs/captions.vtt`);
    expect(hlsMasterPlaylistKey(JOB_ID)).toBe(
      `jobs/${JOB_ID}/outputs/hls/master.m3u8`,
    );
    expect(hlsRenditionPrefix(JOB_ID, '360p')).toBe(
      `jobs/${JOB_ID}/outputs/hls/360p/`,
    );
    expect(hlsRenditionPlaylistKey(JOB_ID, '720p')).toBe(
      `jobs/${JOB_ID}/outputs/hls/720p/index.m3u8`,
    );
  });

  it('never overlaps the source key', () => {
    expect(sourceKey(JOB_ID).startsWith(outputsPrefix(JOB_ID))).toBe(false);
    expect(
      transcribeOutputPrefix(JOB_ID).startsWith(outputsPrefix(JOB_ID)),
    ).toBe(false);
  });
});

describe('SetAsideEventsResponseSchema', () => {
  it('accepts events, including one that cannot be read', () => {
    const result = SetAsideEventsResponseSchema.safeParse({
      count: 2,
      events: [
        {
          messageId: 'm-1',
          uploadKey: uploadKey(JOB_ID),
          firstReceivedAt: '2026-12-08T10:00:00.000Z',
          receiveCount: 4,
        },
        {
          messageId: 'm-2',
          uploadKey: null,
          firstReceivedAt: '2026-12-08T10:00:01.000Z',
          receiveCount: 1,
        },
      ],
      move: { status: 'running', movedCount: 1 },
    });
    expect(result.success).toBe(true);
  });

  it('accepts an empty queue with no move', () => {
    expect(
      SetAsideEventsResponseSchema.safeParse({
        count: 0,
        events: [],
        move: null,
      }).success,
    ).toBe(true);
  });
});
