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
  /** Set to false to run the API without polling for upload events. */
  INGESTION_ENABLED: z.stringbool().default(true),
  /** Deliveries of one upload event before its job is marked failed. */
  INGESTION_MAX_START_ATTEMPTS: z.coerce.number().int().min(1).default(5),
});

export type EnvConfig = z.infer<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  return EnvSchema.parse(config);
}
