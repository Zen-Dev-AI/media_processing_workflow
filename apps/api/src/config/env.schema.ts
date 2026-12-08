import { z } from 'zod';

export const EnvSchema = z.object({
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

  // AWS SDK (S3 + SQS). Locally these point at LocalStack; on AWS leave
  // AWS_ENDPOINT_URL, S3_FORCE_PATH_STYLE and the access keys unset, and the
  // SDK's default provider chain supplies credentials (design D3).
  AWS_ENDPOINT_URL: z.url().optional(),
  AWS_REGION: z.string().min(1).default('us-east-1'),
  AWS_ACCESS_KEY_ID: z.string().min(1).optional(),
  AWS_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  /** Landing bucket that browsers upload into. */
  INGEST_BUCKET: z.string().min(1),
  /** SQS queue that receives the landing bucket's upload events. */
  INGEST_QUEUE_URL: z.url(),
  /** Set to false to run the API without polling for upload events. */
  INGESTION_ENABLED: z.stringbool().default(true),
  /** Deliveries of one upload event before its job is marked failed. */
  INGESTION_MAX_START_ATTEMPTS: z.coerce.number().int().min(1).default(5),
});

export type EnvConfig = z.infer<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  return EnvSchema.parse(config);
}
