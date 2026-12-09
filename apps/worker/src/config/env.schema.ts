import { z } from 'zod';

export const EnvSchema = z.object({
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
    .regex(/^arn:aws[a-z-]*:iam::\d{12}:role\/.+$/, 'Must be an IAM role ARN')
    .optional(),
  /** Shown in CloudTrail for the app's AWS calls. */
  AWS_ROLE_SESSION_NAME: z.string().min(2).max(64).default('media-worker'),
  /** Landing bucket uploads arrive in. */
  INGEST_BUCKET: z.string().min(1),
  /** Long-term bucket a job's source file is promoted to. */
  MEDIA_BUCKET: z.string().min(1),
  /** ffprobe binary: a name on PATH or a full path. */
  FFPROBE_PATH: z.string().min(1).default('ffprobe'),
  /** ffmpeg binary: a name on PATH or a full path. */
  FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
});

export type EnvConfig = z.infer<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  return EnvSchema.parse(config);
}
