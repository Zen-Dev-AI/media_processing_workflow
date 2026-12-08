import { readFile } from 'node:fs/promises';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { expect, type APIRequestContext } from '@playwright/test';
import { type Job, JobListResponseSchema } from '@repo/contracts/jobs';
import {
  type CreateUploadRequest,
  type CreateUploadResponse,
  CreateUploadResponseSchema,
  uploadKey,
} from '@repo/contracts/uploads';
import {
  API_URL,
  MEDIA_FIXTURES_DIR,
  TEST_AWS_ENV,
  TEST_INGEST_BUCKET,
  TEST_INGEST_QUEUE_URL,
} from '../setup/env.js';

// Helpers for tests that go through the whole upload path: API -> LocalStack
// S3 -> S3 event on SQS -> API consumer -> Temporal -> worker.

/**
 * A job reaches its final status within a few seconds: the event arrives
 * through a long poll, and promote and probe are fast on tiny files. Allow for
 * a cold worker and retries.
 */
export const FINAL_STATUS_TIMEOUT_MS = 30_000;

/** A file from test-fixtures/media. */
export async function readFixture(name: string): Promise<Buffer> {
  return readFile(new URL(name, MEDIA_FIXTURES_DIR));
}

export async function requestUpload(
  request: APIRequestContext,
  body: CreateUploadRequest,
): Promise<CreateUploadResponse> {
  const res = await request.post(`${API_URL}/uploads`, { data: body });
  expect(res.status()).toBe(201);
  return CreateUploadResponseSchema.parse(await res.json());
}

/**
 * Posts `file` to storage with a signed form, as the browser does. `fields`
 * overrides let a test break the signed conditions. Returns the HTTP status.
 */
export async function postToStorage(
  request: APIRequestContext,
  upload: CreateUploadResponse['upload'],
  file: { name: string; mimeType: string; buffer: Buffer },
  fields: Record<string, string> = {},
): Promise<number> {
  const res = await request.post(upload.url, {
    // Fields first, the file last: storage ignores fields after the file.
    multipart: { ...upload.fields, ...fields, file },
  });
  return res.status();
}

/** Requests an upload for a fixture and uploads it. Returns the job id. */
export async function uploadFixture(
  request: APIRequestContext,
  fixture: string,
  contentType: string,
  filename = fixture,
): Promise<string> {
  const buffer = await readFixture(fixture);
  const { jobId, upload } = await requestUpload(request, {
    filename,
    contentType,
    sizeBytes: buffer.length,
  });
  const status = await postToStorage(request, upload, {
    name: filename,
    mimeType: contentType,
    buffer,
  });
  expect(status).toBe(204);
  return jobId;
}

export async function listJobs(request: APIRequestContext): Promise<Job[]> {
  const res = await request.get(`${API_URL}/jobs`);
  expect(res.status()).toBe(200);
  return JobListResponseSchema.parse(await res.json()).jobs;
}

/** Polls GET /jobs until the job exists and is final, then returns it. */
export async function waitForFinalJob(
  request: APIRequestContext,
  id: string,
): Promise<Job> {
  let job: Job | undefined;
  await expect
    .poll(
      async () => {
        job = (await listJobs(request)).find((j) => j.id === id);
        return job?.status;
      },
      { timeout: FINAL_STATUS_TIMEOUT_MS },
    )
    .toMatch(/^(succeeded|failed)$/);
  return job!;
}

/**
 * Sends an S3 "object created" event for a job's upload key to the e2e
 * queue by hand, as a redelivered or duplicated notification would arrive.
 */
export async function sendUploadEvent(jobId: string): Promise<void> {
  const sqs = new SQSClient({
    endpoint: TEST_AWS_ENV.AWS_ENDPOINT_URL,
    region: TEST_AWS_ENV.AWS_REGION,
    credentials: {
      accessKeyId: TEST_AWS_ENV.AWS_ACCESS_KEY_ID,
      secretAccessKey: TEST_AWS_ENV.AWS_SECRET_ACCESS_KEY,
    },
  });
  try {
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: TEST_INGEST_QUEUE_URL,
        MessageBody: JSON.stringify({
          Records: [
            {
              eventName: 'ObjectCreated:Post',
              s3: {
                bucket: { name: TEST_INGEST_BUCKET },
                object: { key: uploadKey(jobId) },
              },
            },
          ],
        }),
      }),
    );
  } finally {
    sqs.destroy();
  }
}
