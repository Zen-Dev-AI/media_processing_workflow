import { DatabaseConfigError, resolveDatabaseUrl } from '@repo/db';
import { z } from 'zod';

/** An empty value counts as unset, so a blank `.env` line turns a setting off. */
const blankAsUnset = (value: unknown) => (value === '' ? undefined : value);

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

/** Captions need the stage's queue and job prefix (add-captions D7). */
function requireAnalysisSettings(
  env: {
    CAPTIONS_ENABLED: boolean;
    ANALYSIS_EVENTS_QUEUE_URL?: string;
    ANALYSIS_JOB_PREFIX?: string;
  },
  ctx: z.RefinementCtx,
): void {
  if (!env.CAPTIONS_ENABLED) return;
  for (const key of [
    'ANALYSIS_EVENTS_QUEUE_URL',
    'ANALYSIS_JOB_PREFIX',
  ] as const) {
    if (env[key] === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message:
          'Required while captions are on: run `pnpm infra:env dev`, or set CAPTIONS_ENABLED=false',
      });
    }
  }
}

export const EnvSchema = z.preprocess(
  withDatabaseUrl,
  z
    .object({
      NODE_ENV: z
        .enum(['development', 'test', 'production'])
        .default('development'),
      DATABASE_URL: z
        .string()
        .min(1)
        .default('postgresql://postgres:postgres@localhost:5433/app_db'),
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
      /**
       * Transcodes (preview and HLS renditions) run at once on this worker, on
       * the queue `<TEMPORAL_TASK_QUEUE>-transcode` (add-processing-pipeline D6).
       */
      TRANSCODE_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
      /**
       * How often the `reconcile-jobs-<task queue>` Schedule runs: a number and a unit
       * (`s`, `m` or `h`), e.g. `2m` (add-processing-pipeline D10).
       */
      RECONCILE_INTERVAL: z
        .string()
        .regex(
          /^[1-9]\d*[smh]$/,
          'Must be a number and a unit (s, m or h), e.g. 2m',
        )
        .default('2m'),

      // AWS SDK (S3) against a deployed stage (add-aws-dev-environment D6).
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
      AWS_ROLE_SESSION_NAME: z.string().min(2).max(64).default('media-worker'),
      /** Landing bucket uploads arrive in. */
      INGEST_BUCKET: z.string().min(1),
      /** Long-term bucket a job's source file is promoted to. */
      MEDIA_BUCKET: z.string().min(1),
      /**
       * Captions through Amazon Transcribe (add-captions D7). Off, the
       * `captions` step is recorded as skipped and AWS is never asked.
       */
      CAPTIONS_ENABLED: z.preprocess(
        blankAsUnset,
        z.stringbool().default(true),
      ),
      /** Queue where analysis services report ended jobs; needed for captions. */
      ANALYSIS_EVENTS_QUEUE_URL: z.preprocess(blankAsUnset, z.url().optional()),
      /** Starts the names of this stage's analysis jobs; needed for captions. */
      ANALYSIS_JOB_PREFIX: z.preprocess(
        blankAsUnset,
        z
          .string()
          .regex(/^[\w.-]+$/)
          .optional(),
      ),
      /** ffprobe binary: a name on PATH or a full path. */
      FFPROBE_PATH: z.string().min(1).default('ffprobe'),
      /** ffmpeg binary: a name on PATH or a full path. */
      FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
    })
    .superRefine(requireAnalysisSettings)
    .transform(withTemporalTlsDefault),
);

export type EnvConfig = z.infer<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  return EnvSchema.parse(config);
}
