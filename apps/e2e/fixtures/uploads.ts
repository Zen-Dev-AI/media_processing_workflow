import { readFile } from 'node:fs/promises';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import {
  type APIRequestContext,
  expect,
  request as playwrightRequest,
} from '@playwright/test';
import { type Job, JobListResponseSchema } from '@repo/contracts/jobs';
import {
  type CreateUploadRequest,
  type CreateUploadResponse,
  CreateUploadResponseSchema,
  uploadKey,
} from '@repo/contracts/uploads';
import {
  API_URL,
  AWS_PROFILE,
  loadE2eStage,
  MEDIA_FIXTURES_DIR,
} from '../setup/env.js';

// Helpers for tests that go through the whole upload path: API -> S3 (the
// e2e AWS stage) -> S3 event on SQS -> API consumer -> Temporal -> worker.

/**
 * A job reaches its final status within a few seconds: the D12 spike measured
 * S3 -> SQS delivery at 1.3 s at most, and promote and probe (ffprobe reading a
 * signed HTTPS URL) are fast on tiny files. Allow for a cold worker, STS role
 * sessions on first use, and activity retries.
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
 *
 * Uses its own request context: the signed form is the only credential, and
 * storage rejects a form post that also carries the API's bearer header.
 */
export async function postToStorage(
  upload: CreateUploadResponse['upload'],
  file: { name: string; mimeType: string; buffer: Buffer },
  fields: Record<string, string> = {},
): Promise<number> {
  const storage = await playwrightRequest.newContext();
  try {
    const res = await storage.post(upload.url, {
      // Fields first, the file last: storage ignores fields after the file.
      multipart: { ...upload.fields, ...fields, file },
    });
    return res.status();
  } finally {
    await storage.dispose();
  }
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
  const status = await postToStorage(upload, {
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
  const stage = loadE2eStage();
  // The test runner is tooling, not an app: it uses the developer's own
  // sign-in, not one of the stage's app roles (design D10).
  const sqs = new SQSClient({
    region: stage.region,
    credentials: fromNodeProviderChain({ profile: AWS_PROFILE }),
  });
  try {
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: stage.ingestQueueUrl,
        MessageBody: JSON.stringify({
          Records: [
            {
              eventName: 'ObjectCreated:Post',
              s3: {
                bucket: { name: stage.ingestBucket },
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
