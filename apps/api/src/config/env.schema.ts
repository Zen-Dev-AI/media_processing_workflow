import { EmailSchema, SignUpRequestSchema } from '@repo/contracts/auth';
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

export const EnvSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    API_PORT: z.coerce.number().int().positive().default(3001),
    DATABASE_URL: z
      .string()
      .min(1)
      .default('postgresql://postgres:postgres@localhost:5433/app_db'),
    CORS_ORIGIN: z.string().min(1).default('http://localhost:3000'),
    TEMPORAL_ADDRESS: z.string().min(1).default('localhost:7233'),
    TEMPORAL_NAMESPACE: z.string().min(1).default('default'),
    TEMPORAL_TASK_QUEUE: z.string().min(1).default('media-processing'),

    // AWS SDK (S3 + SQS) against a deployed stage (add-aws-dev-environment D6).
    // `pnpm infra:env dev` writes the region, profile, role and resource names.
    AWS_REGION: z.string().min(1).default('us-east-1'),
    /** Profile for the source credentials (the developer's SSO sign-in). */
    AWS_PROFILE: z.string().min(1).optional(),
    /** The app's role in the stage; unset to use the default chain as is. */
    AWS_ROLE_ARN: z
      .string()
      .regex(/^arn:aws[a-z-]*:iam::\d{12}:role\/.+$/, 'Must be an IAM role ARN')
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
  });

export type EnvConfig = z.infer<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  return EnvSchema.parse(config);
}
