import { EmailSchema, SignUpRequestSchema } from '@repo/contracts/auth';
import { DatabaseConfigError, resolveDatabaseUrl } from '@repo/db';
import { z } from 'zod';

export const JWT_SECRET_MIN_BYTES = 32;

/** A duration in the authentication package's format: `900s`, `15m`, `7d`. */
const DurationSchema = z
  .string()
  .regex(/^\d+(ms|s|m|h|d|w)$/, 'Must be a duration such as 15m or 7d')
  .transform(
    (value) => value as `${number}${'ms' | 's' | 'm' | 'h' | 'd' | 'w'}`,
  );

/** An empty value counts as unset, so a blank `.env` line turns a setting off. */
const blankAsUnset = (value: unknown) => (value === '' ? undefined : value);

export const DEV_USER_IN_PRODUCTION_MESSAGE =
  'DEV_USER_EMAIL and DEV_USER_PASSWORD must not be set in production';
export const DEV_USER_INCOMPLETE_MESSAGE =
  'Set both DEV_USER_EMAIL and DEV_USER_PASSWORD, or neither';

/**
 * Fills in `DATABASE_URL` from the separate `DATABASE_*` fields a deployed
 * stage sets, and adds TLS when `DATABASE_SSL=require` (add-staging-stage D4).
 */
function withDatabaseUrl(input: unknown, ctx: z.RefinementCtx): unknown {
  if (typeof input !== 'object' || input === null) {
    return input;
  }
  try {
    const url = resolveDatabaseUrl(input as Record<string, unknown>);
    return url === undefined ? input : { ...input, DATABASE_URL: url };
  } catch (error) {
    if (!(error instanceof DatabaseConfigError)) {
      throw error;
    }
    ctx.addIssue({ code: 'custom', path: [error.key], message: error.message });
    return input;
  }
}

/** TLS to Temporal defaults to on when an API key is set (add-staging-stage D8). */
function withTemporalTlsDefault<
  T extends { TEMPORAL_API_KEY?: string; TEMPORAL_TLS?: boolean },
>(env: T): T & { TEMPORAL_TLS: boolean } {
  return {
    ...env,
    TEMPORAL_TLS: env.TEMPORAL_TLS ?? env.TEMPORAL_API_KEY !== undefined,
  };
}

export const EnvSchema = z.preprocess(
  withDatabaseUrl,
  z
    .object({
      NODE_ENV: z
        .enum(['development', 'test', 'production'])
        .default('development'),
      API_PORT: z.coerce.number().int().positive().default(3001),
      /**
       * Route prefix, e.g. `api` serves `/api/jobs`; unset serves routes at the
       * root (add-staging-stage D8). Slashes around it are ignored.
       */
      API_BASE_PATH: z.preprocess(
        (value) =>
          typeof value === 'string' ? value.replace(/^\/+|\/+$/g, '') : value,
        z
          .string()
          .regex(
            /^([a-z0-9-]+(\/[a-z0-9-]+)*)?$/,
            'Must be path segments of lowercase letters, digits and dashes',
          )
          .default(''),
      ),
      DATABASE_URL: z
        .string()
        .min(1)
        .default('postgresql://postgres:postgres@localhost:5433/app_db'),
      CORS_ORIGIN: z.string().min(1).default('http://localhost:3000'),
      TEMPORAL_ADDRESS: z.string().min(1).default('localhost:7233'),
      TEMPORAL_NAMESPACE: z.string().min(1).default('default'),
      TEMPORAL_TASK_QUEUE: z.string().min(1).default('media-processing'),
      /** Temporal Cloud API key; unset for the local dev server (add-staging-stage D8). */
      TEMPORAL_API_KEY: z.preprocess(
        blankAsUnset,
        z.string().min(1).optional(),
      ),
      /** TLS to Temporal; on by default when an API key is set. */
      TEMPORAL_TLS: z.preprocess(blankAsUnset, z.stringbool().optional()),

      // AWS SDK (S3 + SQS) against a deployed stage (add-aws-dev-environment D6).
      // `pnpm infra:env dev` writes the region, profile, role and resource names.
      AWS_REGION: z.string().min(1).default('us-east-1'),
      /** Profile for the source credentials (the developer's SSO sign-in). */
      AWS_PROFILE: z.string().min(1).optional(),
      /** The app's role in the stage; unset to use the default chain as is. */
      AWS_ROLE_ARN: z
        .string()
        .regex(
          /^arn:aws[a-z-]*:iam::\d{12}:role\/.+$/,
          'Must be an IAM role ARN',
        )
        .optional(),
      /** Shown in CloudTrail for the app's AWS calls. */
      AWS_ROLE_SESSION_NAME: z.string().min(2).max(64).default('media-api'),
      /** Landing bucket that browsers upload into. */
      INGEST_BUCKET: z.string().min(1),
      /** SQS queue that receives the landing bucket's upload events. */
      INGEST_QUEUE_URL: z.url(),
      /** The upload events' dead-letter queue: events set aside after every attempt failed. */
      INGEST_DLQ_URL: z.url(),
      /** Long-term bucket holding job outputs, read through signed links. */
      MEDIA_BUCKET: z.string().min(1),
      /** Set to false to run the API without polling for upload events. */
      INGESTION_ENABLED: z.stringbool().default(true),
      /** Deliveries of one upload event before its job is marked failed. */
      INGESTION_MAX_START_ATTEMPTS: z.coerce.number().int().min(1).default(5),

      // Authentication (add-authentication D2, D3, D4, D8).
      /** HS256 signing secret for access tokens; at least 32 bytes. */
      JWT_SECRET: z
        .string()
        .refine(
          (value) => Buffer.byteLength(value, 'utf8') >= JWT_SECRET_MIN_BYTES,
          {
            error: `Must be at least ${JWT_SECRET_MIN_BYTES} bytes`,
          },
        ),
      JWT_ISSUER: z.string().min(1).default('media-api'),
      JWT_AUDIENCE: z.string().min(1).default('media-web'),
      /** Access-token lifetime, e.g. `15m`. */
      ACCESS_TOKEN_TTL: DurationSchema.default('15m'),
      /** Refresh-token and sign-in lifetime, e.g. `7d`; also the cookie's Max-Age. */
      REFRESH_TOKEN_TTL: DurationSchema.default('7d'),
      /** Set to false only for plain-HTTP hosts other than localhost. */
      COOKIE_SECURE: z.stringbool().default(true),
      /** Requests per minute per IP across the API. */
      THROTTLE_LIMIT: z.coerce.number().int().min(1).default(600),
      /**
       * Proxies in front of the API that append to `X-Forwarded-For`, so the
       * rate limits see the visitor's IP. 0 ignores the header. Too high a
       * number lets clients fake their IP.
       */
      TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
      /** Most open GET /job-events streams per API instance (add-live-job-updates D6). */
      JOB_EVENTS_MAX_STREAMS: z.coerce.number().int().min(1).default(100),
      /** Heartbeat interval on an open stream, in ms (D4); under 30 s. */
      JOB_EVENTS_HEARTBEAT_MS: z.coerce
        .number()
        .int()
        .min(1000)
        .max(30_000)
        .default(15_000),

      // Development user (add-dev-user D2): created on startup in development.
      /** Its email, normalized like sign-up's. */
      DEV_USER_EMAIL: z.preprocess(blankAsUnset, EmailSchema.optional()),
      /** Its password, within sign-up's length limits. */
      DEV_USER_PASSWORD: z.preprocess(
        blankAsUnset,
        SignUpRequestSchema.shape.password.optional(),
      ),
    })
    .superRefine((env, ctx) => {
      const email = env.DEV_USER_EMAIL !== undefined;
      const password = env.DEV_USER_PASSWORD !== undefined;
      if ((email || password) && env.NODE_ENV === 'production') {
        ctx.addIssue({
          code: 'custom',
          path: [email ? 'DEV_USER_EMAIL' : 'DEV_USER_PASSWORD'],
          message: DEV_USER_IN_PRODUCTION_MESSAGE,
        });
      } else if (email !== password) {
        ctx.addIssue({
          code: 'custom',
          path: [email ? 'DEV_USER_PASSWORD' : 'DEV_USER_EMAIL'],
          message: DEV_USER_INCOMPLETE_MESSAGE,
        });
      }
    })
    .transform(withTemporalTlsDefault),
);

export type EnvConfig = z.infer<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  return EnvSchema.parse(config);
}
