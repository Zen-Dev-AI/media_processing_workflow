import {
  DeleteObjectsCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { createDb, runMigrations, sql } from '@repo/db';
import {
  AWS_PROFILE,
  DEPLOY_E2E_MESSAGE,
  type E2eStage,
  loadE2eStage,
  SIGN_IN_MESSAGE,
  TEST_DATABASE_NAME,
  TEST_DATABASE_URL,
} from './env.js';

/**
 * Runs before any test (design D10 of add-aws-dev-environment):
 *
 * 1. checks the developer is signed in to AWS;
 * 2. checks the e2e stage exists;
 * 3. creates and migrates the test database;
 * 4. deletes uploads left in the e2e landing bucket by an earlier run.
 *
 * The queue is not purged: on SQS a purge takes up to 60 s and can drop
 * events sent meanwhile. Stale events are harmless once their uploads are
 * gone, because an event for a missing object creates no job.
 */
export default async function globalSetup(): Promise<void> {
  const stage = loadE2eStage();
  const credentials = fromNodeProviderChain({ profile: AWS_PROFILE });

  await checkSignedIn(stage, credentials);
  const s3 = new S3Client({ region: stage.region, credentials });
  try {
    await checkStageExists(s3, stage);
    await prepareDatabase();
    await deleteLeftoverUploads(s3, stage);
  } finally {
    s3.destroy();
  }
}

type Credentials = ReturnType<typeof fromNodeProviderChain>;

async function checkSignedIn(
  stage: E2eStage,
  credentials: Credentials,
): Promise<void> {
  const sts = new STSClient({ region: stage.region, credentials });
  try {
    await sts.send(new GetCallerIdentityCommand({}));
  } catch (err) {
    throw new Error(
      `AWS credentials for profile "${AWS_PROFILE}" are missing or expired. ${SIGN_IN_MESSAGE}\n(${firstLine(err)})`,
    );
  } finally {
    sts.destroy();
  }
}

async function checkStageExists(s3: S3Client, stage: E2eStage): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: stage.ingestBucket }));
  } catch (err) {
    throw new Error(
      `The e2e stage's landing bucket ${stage.ingestBucket} is not reachable; infra/cdk-outputs.json may be stale. ${DEPLOY_E2E_MESSAGE}\n(${firstLine(err)})`,
    );
  }
}

async function prepareDatabase(): Promise<void> {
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
}

async function deleteLeftoverUploads(
  s3: S3Client,
  stage: E2eStage,
): Promise<void> {
  let continuationToken: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({
        Bucket: stage.ingestBucket,
        Prefix: 'uploads/',
        ContinuationToken: continuationToken,
      }),
    );
    const keys = (page.Contents ?? []).flatMap((o) =>
      o.Key ? [{ Key: o.Key }] : [],
    );
    if (keys.length > 0) {
      await s3.send(
        new DeleteObjectsCommand({
          Bucket: stage.ingestBucket,
          Delete: { Objects: keys, Quiet: true },
        }),
      );
    }
    continuationToken = page.NextContinuationToken;
  } while (continuationToken);
}

function firstLine(err: unknown): string {
  return String(err instanceof Error ? err.message : err).split('\n')[0]!;
}
