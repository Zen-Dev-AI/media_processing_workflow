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

/** Name of the test database, from the last segment of its URL. */
export const TEST_DATABASE_NAME = new URL(TEST_DATABASE_URL).pathname.slice(1);

// Tests truncate tables. Refuse anything that isn't clearly a test database.
if (!TEST_DATABASE_NAME.endsWith('_test')) {
  throw new Error(
    `E2E_DATABASE_URL must point at a database whose name ends in "_test" (got "${TEST_DATABASE_NAME}").`,
  );
}

// Object storage and upload events (LocalStack from `docker compose up`).
// The init script creates e2e-only buckets and a queue, so e2e uploads never
// reach the dev ingestion consumer or the dev buckets, and the reverse.
export const AWS_ENDPOINT_URL =
  process.env.E2E_AWS_ENDPOINT_URL ?? 'http://localhost:4566';
export const TEST_INGEST_BUCKET = 'ingest-e2e';
export const TEST_MEDIA_BUCKET = 'media-e2e';
export const TEST_INGEST_QUEUE_URL = `${AWS_ENDPOINT_URL}/000000000000/ingest-events-e2e`;

/** AWS SDK settings for LocalStack, shared by the e2e API and worker. */
export const TEST_AWS_ENV = {
  AWS_ENDPOINT_URL,
  AWS_REGION: 'us-east-1',
  // LocalStack accepts any credentials; these are not secrets.
  AWS_ACCESS_KEY_ID: 'test',
  AWS_SECRET_ACCESS_KEY: 'test',
  S3_FORCE_PATH_STYLE: 'true',
  INGEST_BUCKET: TEST_INGEST_BUCKET,
} as const;

/** Test media shared with the worker's unit tests. */
export const MEDIA_FIXTURES_DIR = new URL(
  '../../../test-fixtures/media/',
  import.meta.url,
);
