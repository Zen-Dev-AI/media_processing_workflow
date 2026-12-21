import { existsSync, readFileSync } from 'node:fs';

// The e2e suite runs its own API and web servers on dedicated ports against a
// dedicated database, so it never touches the dev servers or the dev data.

export const API_PORT = 3101;
export const WEB_PORT = 3100;

export const API_URL = `http://localhost:${API_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;

export const TEST_DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  'postgresql://postgres:postgres@localhost:5433/app_db_test';

/**
 * Temporal task queue for the suite's own worker. A separate queue keeps e2e
 * jobs away from a dev worker (which polls `media-processing`) and the reverse.
 */
export const TEST_TASK_QUEUE =
  process.env.E2E_TEMPORAL_TASK_QUEUE ?? 'media-processing-e2e';

/** The Temporal server the suite's worker uses: the local dev server. */
export const TEMPORAL_ADDRESS =
  process.env.E2E_TEMPORAL_ADDRESS ?? 'localhost:7233';
export const TEMPORAL_NAMESPACE = 'default';

/**
 * The suite worker's reconcile Schedule. Mirrors `reconcileScheduleId` in
 * `apps/worker/src/reconcile/reconcile-schedule.ts`.
 */
export const TEST_RECONCILE_SCHEDULE_ID = `reconcile-jobs-${TEST_TASK_QUEUE}`;

/**
 * Signing key for the suite's API. A fixed test value: it signs only tokens
 * for throwaway users in the test database.
 */
export const E2E_JWT_SECRET = 'e2e-only-jwt-secret-not-for-real-use-0123456789';

/** Name of the test database, from the last segment of its URL. */
export const TEST_DATABASE_NAME = new URL(TEST_DATABASE_URL).pathname.slice(1);

// Tests truncate tables. Refuse anything that isn't clearly a test database.
if (!TEST_DATABASE_NAME.endsWith('_test')) {
  throw new Error(
    `E2E_DATABASE_URL must point at a database whose name ends in "_test" (got "${TEST_DATABASE_NAME}").`,
  );
}

// Object storage and upload events: the deployed `e2e` AWS stage
// (`pnpm infra:deploy e2e`), separate from the `dev` stage the local apps use.
// Names and role ARNs come from the stack outputs that `infra:deploy` writes.
// See openspec/changes/add-aws-dev-environment/design.md (D8, D10).

export const E2E_STACK_NAME = 'MediaIngestion-e2e';
const OUTPUTS_FILE = new URL(
  '../../../infra/cdk-outputs.json',
  import.meta.url,
);

export const DEPLOY_E2E_MESSAGE = 'Deploy the e2e stage: pnpm infra:deploy e2e';
export const SIGN_IN_MESSAGE = 'Sign in to AWS: aws sso login';

/** Profile for the test runner's own AWS calls and the apps' source credentials. */
export const AWS_PROFILE =
  process.env.E2E_AWS_PROFILE ?? process.env.AWS_PROFILE ?? 'default';

export interface E2eStage {
  region: string;
  ingestBucket: string;
  mediaBucket: string;
  ingestQueueUrl: string;
  ingestDlqUrl: string;
  apiRoleArn: string;
  workerRoleArn: string;
}

/**
 * Reads the `e2e` stage's outputs. Throws with the deploy step when the stage
 * has never been deployed (or was destroyed), so the run stops before any
 * server or test starts.
 */
export function loadE2eStage(): E2eStage {
  const all = existsSync(OUTPUTS_FILE)
    ? (JSON.parse(readFileSync(OUTPUTS_FILE, 'utf8')) as Record<
        string,
        Record<string, string> | undefined
      >)
    : {};
  const outputs = all[E2E_STACK_NAME];
  const get = (name: string): string => {
    const value = outputs?.[name];
    if (!value) {
      throw new Error(
        `The e2e AWS stage is not deployed (no ${name} for ${E2E_STACK_NAME} in infra/cdk-outputs.json). ${DEPLOY_E2E_MESSAGE}`,
      );
    }
    return value;
  };
  const ingestQueueUrl = get('IngestQueueUrl');
  return {
    region:
      /^https:\/\/sqs\.([a-z0-9-]+)\./.exec(ingestQueueUrl)?.[1] ?? 'us-east-1',
    ingestBucket: get('IngestBucketName'),
    mediaBucket: get('MediaBucketName'),
    ingestQueueUrl,
    ingestDlqUrl: get('IngestDlqUrl'),
    apiRoleArn: get('ApiRoleArn'),
    workerRoleArn: get('WorkerRoleArn'),
  };
}

/** Env for the e2e API: the e2e stage, assumed as its ApiRole. */
export function apiAwsEnv(stage: E2eStage): Record<string, string> {
  return {
    AWS_REGION: stage.region,
    AWS_PROFILE,
    AWS_ROLE_ARN: stage.apiRoleArn,
    AWS_ROLE_SESSION_NAME: 'media-e2e-api',
    INGEST_BUCKET: stage.ingestBucket,
    INGEST_QUEUE_URL: stage.ingestQueueUrl,
    INGEST_DLQ_URL: stage.ingestDlqUrl,
    MEDIA_BUCKET: stage.mediaBucket,
  };
}

/** Env for the e2e worker: the e2e stage, assumed as its WorkerRole. */
export function workerAwsEnv(stage: E2eStage): Record<string, string> {
  return {
    AWS_REGION: stage.region,
    AWS_PROFILE,
    AWS_ROLE_ARN: stage.workerRoleArn,
    AWS_ROLE_SESSION_NAME: 'media-e2e-worker',
    INGEST_BUCKET: stage.ingestBucket,
    MEDIA_BUCKET: stage.mediaBucket,
  };
}

/** Test media shared with the worker's unit tests. */
export const MEDIA_FIXTURES_DIR = new URL(
  '../../../test-fixtures/media/',
  import.meta.url,
);
