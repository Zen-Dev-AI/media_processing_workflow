import { describe, expect, it } from 'vitest';
import {
  DEV_USER_IN_PRODUCTION_MESSAGE,
  DEV_USER_INCOMPLETE_MESSAGE,
  EnvSchema,
} from './env.schema.js';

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
      TRUSTED_PROXY_HOPS: 0,
      JOB_EVENTS_MAX_STREAMS: 100,
      JOB_EVENTS_HEARTBEAT_MS: 15_000,
    });
  });

  it.each(['true', '-1', '1.5'])('refuses TRUSTED_PROXY_HOPS=%s', (value) => {
    expect(
      EnvSchema.safeParse({ ...base, TRUSTED_PROXY_HOPS: value }).success,
    ).toBe(false);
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

describe('EnvSchema development user (add-dev-user D2)', () => {
  const devUser = {
    DEV_USER_EMAIL: 'admin@test.com',
    DEV_USER_PASSWORD: 'a-long-enough-password',
  };
  const messages = (input: Record<string, unknown>) => {
    const result = EnvSchema.safeParse({ ...base, ...input });
    return result.success ? [] : result.error.issues.map((i) => i.message);
  };

  it('is off when neither setting is given', () => {
    const env = EnvSchema.parse(base);
    expect(env.DEV_USER_EMAIL).toBeUndefined();
    expect(env.DEV_USER_PASSWORD).toBeUndefined();
  });

  it('treats empty values as unset', () => {
    const env = EnvSchema.parse({
      ...base,
      DEV_USER_EMAIL: '',
      DEV_USER_PASSWORD: '',
    });
    expect(env.DEV_USER_EMAIL).toBeUndefined();
    expect(env.DEV_USER_PASSWORD).toBeUndefined();
  });

  it('reads both settings, normalizing the email like sign-up', () => {
    const env = EnvSchema.parse({
      ...base,
      ...devUser,
      DEV_USER_EMAIL: ' Admin@Test.com ',
    });
    expect(env.DEV_USER_EMAIL).toBe('admin@test.com');
    expect(env.DEV_USER_PASSWORD).toBe(devUser.DEV_USER_PASSWORD);
  });

  it('requires both settings or neither', () => {
    expect(messages({ DEV_USER_EMAIL: 'admin@test.com' })).toEqual([
      DEV_USER_INCOMPLETE_MESSAGE,
    ]);
    expect(messages({ DEV_USER_PASSWORD: 'a-long-enough-password' })).toEqual([
      DEV_USER_INCOMPLETE_MESSAGE,
    ]);
  });

  it('rejects an invalid email', () => {
    expect(messages({ ...devUser, DEV_USER_EMAIL: 'not-an-email' })).toEqual([
      'Enter a valid email address',
    ]);
  });

  it('rejects a password sign-up would refuse', () => {
    expect(messages({ ...devUser, DEV_USER_PASSWORD: 'short' })).toEqual([
      'Use at least 8 characters',
    ]);
  });

  it('is allowed in development and test', () => {
    for (const NODE_ENV of ['development', 'test']) {
      expect(messages({ ...devUser, NODE_ENV })).toEqual([]);
    }
  });

  it('refuses either setting in production', () => {
    expect(messages({ ...devUser, NODE_ENV: 'production' })).toEqual([
      DEV_USER_IN_PRODUCTION_MESSAGE,
    ]);
    expect(
      messages({
        DEV_USER_PASSWORD: 'a-long-enough-password',
        NODE_ENV: 'production',
      }),
    ).toEqual([DEV_USER_IN_PRODUCTION_MESSAGE]);
  });

  it('accepts production with both settings empty', () => {
    expect(
      messages({
        DEV_USER_EMAIL: '',
        DEV_USER_PASSWORD: '',
        NODE_ENV: 'production',
      }),
    ).toEqual([]);
  });
});

describe('EnvSchema deployed-stage settings (add-staging-stage D4, D8)', () => {
  const fields = {
    DATABASE_HOST: 'db.internal',
    DATABASE_PORT: '5432',
    DATABASE_NAME: 'app_db',
    DATABASE_USER: 'app',
    DATABASE_PASSWORD: 'secret',
  };

  it('keeps the local database URL by default', () => {
    expect(EnvSchema.parse(base).DATABASE_URL).toBe(
      'postgresql://postgres:postgres@localhost:5433/app_db',
    );
  });

  it('builds DATABASE_URL from the separate fields, with TLS', () => {
    const env = EnvSchema.parse({
      ...base,
      ...fields,
      DATABASE_SSL: 'require',
    });
    expect(env.DATABASE_URL).toBe(
      'postgresql://app:secret@db.internal:5432/app_db?sslmode=require',
    );
  });

  it('reports a partial set of fields under the missing key', () => {
    const result = EnvSchema.safeParse({
      ...base,
      DATABASE_HOST: 'db.internal',
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['DATABASE_PORT']);
  });

  it('connects to Temporal without TLS or a key by default', () => {
    const env = EnvSchema.parse(base);
    expect(env.TEMPORAL_API_KEY).toBeUndefined();
    expect(env.TEMPORAL_TLS).toBe(false);
  });

  it('turns TLS on when an API key is set', () => {
    const env = EnvSchema.parse({ ...base, TEMPORAL_API_KEY: 'key' });
    expect(env.TEMPORAL_TLS).toBe(true);
  });

  it('lets TEMPORAL_TLS override the default', () => {
    expect(
      EnvSchema.parse({
        ...base,
        TEMPORAL_API_KEY: 'key',
        TEMPORAL_TLS: 'false',
      }).TEMPORAL_TLS,
    ).toBe(false);
    expect(
      EnvSchema.parse({ ...base, TEMPORAL_TLS: 'true' }).TEMPORAL_TLS,
    ).toBe(true);
  });

  it('treats a blank API key as unset', () => {
    const env = EnvSchema.parse({ ...base, TEMPORAL_API_KEY: '' });
    expect(env.TEMPORAL_API_KEY).toBeUndefined();
    expect(env.TEMPORAL_TLS).toBe(false);
  });
});

describe('EnvSchema API_BASE_PATH (add-staging-stage D8)', () => {
  it.each([
    [undefined, ''],
    ['', ''],
    ['api', 'api'],
    ['/api/', 'api'],
    ['api/v1', 'api/v1'],
  ])('reads %j as %j', (value, expected) => {
    expect(
      EnvSchema.parse({ ...base, API_BASE_PATH: value }).API_BASE_PATH,
    ).toBe(expected);
  });

  it.each(['API', 'a b', 'api//v1', '../x'])('refuses %j', (value) => {
    expect(EnvSchema.safeParse({ ...base, API_BASE_PATH: value }).success).toBe(
      false,
    );
  });
});
