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

  // AWS SDK (LocalStack locally). Endpoint and access keys are unset on AWS,
  // where the SDK's default provider chain supplies credentials.
  AWS_ENDPOINT_URL: z.url().optional(),
  AWS_REGION: z.string().min(1).default('us-east-1'),
  AWS_ACCESS_KEY_ID: z.string().min(1).optional(),
  AWS_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  /** Landing bucket uploads arrive in. */
  INGEST_BUCKET: z.string().min(1),
  /** Long-term bucket a job's source file is promoted to. */
  MEDIA_BUCKET: z.string().min(1),
  /** ffprobe binary: a name on PATH or a full path. */
  FFPROBE_PATH: z.string().min(1).default('ffprobe'),
});

export type EnvConfig = z.infer<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  return EnvSchema.parse(config);
}
