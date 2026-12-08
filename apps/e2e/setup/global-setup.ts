import { PurgeQueueCommand, SQSClient } from '@aws-sdk/client-sqs';
import { createDb, runMigrations, sql } from '@repo/db';
import {
  TEST_AWS_ENV,
  TEST_DATABASE_NAME,
  TEST_DATABASE_URL,
  TEST_INGEST_QUEUE_URL,
} from './env.js';

/**
 * Creates the test database if it doesn't exist, applies migrations, and
 * empties the e2e upload event queue so events from an earlier, interrupted
 * run cannot create jobs during this one.
 */
export default async function globalSetup(): Promise<void> {
  const adminUrl = new URL(TEST_DATABASE_URL);
  adminUrl.pathname = '/postgres';

  const admin = createDb(adminUrl.toString());
  try {
    const existing = await admin.db.execute(
      sql`select 1 from pg_database where datname = ${TEST_DATABASE_NAME}`,
    );
    if (existing.length === 0) {
      await admin.db.execute(
        sql`create database ${sql.identifier(TEST_DATABASE_NAME)}`,
      );
    }
  } finally {
    await admin.close();
  }

  await runMigrations(TEST_DATABASE_URL);
  await purgeEventQueue();
}

async function purgeEventQueue(): Promise<void> {
  const sqs = new SQSClient({
    endpoint: TEST_AWS_ENV.AWS_ENDPOINT_URL,
    region: TEST_AWS_ENV.AWS_REGION,
    credentials: {
      accessKeyId: TEST_AWS_ENV.AWS_ACCESS_KEY_ID,
      secretAccessKey: TEST_AWS_ENV.AWS_SECRET_ACCESS_KEY,
    },
  });
  try {
    await sqs.send(new PurgeQueueCommand({ QueueUrl: TEST_INGEST_QUEUE_URL }));
  } catch (err) {
    throw new Error(
      `Could not reach the e2e upload queue at ${TEST_INGEST_QUEUE_URL}. Is LocalStack running (docker compose up -d --wait)? ${String(err)}`,
    );
  } finally {
    sqs.destroy();
  }
}
