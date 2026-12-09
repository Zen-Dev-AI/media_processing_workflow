import { describe, expect, it } from 'vitest';
import { EnvSchema } from './env.schema.js';

// The settings every parse needs; the auth tests vary only their own keys.
const base = {
  INGEST_BUCKET: 'ingest-bucket',
  MEDIA_BUCKET: 'media-bucket',
  INGEST_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/000000000000/q',
  INGEST_DLQ_URL: 'https://sqs.us-east-1.amazonaws.com/000000000000/dlq',
  JWT_SECRET: 'x'.repeat(32),
};

describe('EnvSchema auth settings', () => {
  it('applies the defaults', () => {
    const env = EnvSchema.parse(base);
    expect(env).toMatchObject({
      JWT_ISSUER: 'media-api',
      JWT_AUDIENCE: 'media-web',
      ACCESS_TOKEN_TTL: '15m',
      REFRESH_TOKEN_TTL: '7d',
      COOKIE_SECURE: true,
      THROTTLE_LIMIT: 600,
      JOB_EVENTS_MAX_STREAMS: 100,
      JOB_EVENTS_HEARTBEAT_MS: 15_000,
    });
  });

  it('refuses a heartbeat interval over 30 s', () => {
    expect(() =>
      EnvSchema.parse({ ...base, JOB_EVENTS_HEARTBEAT_MS: '60000' }),
    ).toThrow('Too big');
  });

  it('requires JWT_SECRET', () => {
    const { JWT_SECRET: _omitted, ...withoutSecret } = base;
    expect(EnvSchema.safeParse(withoutSecret).success).toBe(false);
  });

  it('rejects a JWT_SECRET shorter than 32 bytes', () => {
    const result = EnvSchema.safeParse({ ...base, JWT_SECRET: 'x'.repeat(31) });
    expect(result.success).toBe(false);
  });

  it('counts the secret in bytes, not characters', () => {
    // 16 characters, 32 bytes in UTF-8.
    const secret = 'é'.repeat(16);
    expect(EnvSchema.safeParse({ ...base, JWT_SECRET: secret }).success).toBe(
      true,
    );
  });

  it('reads COOKIE_SECURE=false and a numeric THROTTLE_LIMIT', () => {
    const env = EnvSchema.parse({
      ...base,
      COOKIE_SECURE: 'false',
      THROTTLE_LIMIT: '10000',
    });
    expect(env.COOKIE_SECURE).toBe(false);
    expect(env.THROTTLE_LIMIT).toBe(10_000);
  });

  it.each(['15', '15 minutes', 'm15', ''])(
    'rejects the token lifetime %j',
    (ttl) => {
      expect(
        EnvSchema.safeParse({ ...base, ACCESS_TOKEN_TTL: ttl }).success,
      ).toBe(false);
    },
  );
});
