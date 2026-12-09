import { EnvSchema } from './env.schema.js';

const REQUIRED = { INGEST_BUCKET: 'ingest', MEDIA_BUCKET: 'media' };

describe('EnvSchema', () => {
  it('defaults the task queue, FFmpeg tools and transcode concurrency', () => {
    expect(EnvSchema.parse(REQUIRED)).toMatchObject({
      TEMPORAL_TASK_QUEUE: 'media-processing',
      TRANSCODE_CONCURRENCY: 2,
      FFMPEG_PATH: 'ffmpeg',
      FFPROBE_PATH: 'ffprobe',
    });
  });

  it('reads TRANSCODE_CONCURRENCY from the environment as a number', () => {
    expect(
      EnvSchema.parse({ ...REQUIRED, TRANSCODE_CONCURRENCY: '4' })
        .TRANSCODE_CONCURRENCY,
    ).toBe(4);
  });

  it.each(['0', '1.5', 'many'])('refuses TRANSCODE_CONCURRENCY=%s', (value) => {
    expect(
      EnvSchema.safeParse({ ...REQUIRED, TRANSCODE_CONCURRENCY: value })
        .success,
    ).toBe(false);
  });
});
