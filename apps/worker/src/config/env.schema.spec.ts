import { EnvSchema } from './env.schema.js';

const BUCKETS = { INGEST_BUCKET: 'ingest', MEDIA_BUCKET: 'media' };
const ANALYSIS = {
  ANALYSIS_EVENTS_QUEUE_URL:
    'https://sqs.us-east-1.amazonaws.com/111122223333/analysis',
  ANALYSIS_JOB_PREFIX: 'MediaIngestion-dev',
};
const REQUIRED = { ...BUCKETS, ...ANALYSIS };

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

describe('EnvSchema deployed-stage settings (add-staging-stage D4, D8)', () => {
  it('builds DATABASE_URL from the separate fields, with TLS', () => {
    const env = EnvSchema.parse({
      ...REQUIRED,
      DATABASE_HOST: 'db.internal',
      DATABASE_PORT: '5432',
      DATABASE_NAME: 'app_db',
      DATABASE_USER: 'app',
      DATABASE_PASSWORD: 'secret',
      DATABASE_SSL: 'require',
    });
    expect(env.DATABASE_URL).toBe(
      'postgresql://app:secret@db.internal:5432/app_db?sslmode=require',
    );
  });

  it('refuses a partial set of database fields', () => {
    expect(
      EnvSchema.safeParse({ ...REQUIRED, DATABASE_USER: 'app' }).success,
    ).toBe(false);
  });

  it('turns Temporal TLS on only when an API key is set', () => {
    expect(EnvSchema.parse(REQUIRED).TEMPORAL_TLS).toBe(false);
    expect(
      EnvSchema.parse({ ...REQUIRED, TEMPORAL_API_KEY: 'key' }).TEMPORAL_TLS,
    ).toBe(true);
  });
});

describe('EnvSchema captions settings (add-captions D7)', () => {
  it('turns captions on by default', () => {
    expect(EnvSchema.parse(REQUIRED)).toMatchObject({
      CAPTIONS_ENABLED: true,
      ...ANALYSIS,
    });
  });

  it.each(['ANALYSIS_EVENTS_QUEUE_URL', 'ANALYSIS_JOB_PREFIX'] as const)(
    'needs %s while captions are on, and says how to fix it',
    (key) => {
      const result = EnvSchema.safeParse({ ...REQUIRED, [key]: '' });

      expect(result.error?.issues).toEqual([
        expect.objectContaining({
          path: [key],
          message: expect.stringContaining('pnpm infra:env dev') as unknown,
        }),
      ]);
    },
  );

  it('needs neither with captions off', () => {
    expect(
      EnvSchema.parse({ ...BUCKETS, CAPTIONS_ENABLED: 'false' })
        .CAPTIONS_ENABLED,
    ).toBe(false);
  });
});
