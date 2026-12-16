import { readFile } from 'node:fs/promises';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import {
  type APIRequestContext,
  expect,
  request as playwrightRequest,
} from '@playwright/test';
import {
  type Job,
  type JobDetail,
  JobDetailResponseSchema,
  type JobListResponse,
  JobListResponseSchema,
  type JobStatus,
} from '@repo/contracts/jobs';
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
 * A job finishes processing within a few seconds: the D12 spike measured
 * S3 -> SQS delivery at 1.3 s at most, probe (ffprobe reading a signed HTTPS
 * URL) is fast on tiny files, and the transcodes of the 1-second fixtures
 * take under a second each. Allow for a cold worker, STS role sessions on
 * first use, and activity retries.
 */
export const FINAL_STATUS_TIMEOUT_MS = 60_000;

/** Where processing stops: waiting for review, or failed. */
export const PROCESSED_STATUSES: readonly JobStatus[] = [
  'awaiting_review',
  'failed',
];

/** Statuses a job never leaves. */
export const FINAL_STATUSES: readonly JobStatus[] = [
  'succeeded',
  'rejected',
  'failed',
];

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

/** One page of GET /jobs, parsed against the contract. */
export async function listJobsPage(
  request: APIRequestContext,
  query: { limit?: number; cursor?: string } = {},
): Promise<JobListResponse> {
  const res = await request.get(`${API_URL}/jobs`, { params: query });
  expect(res.status()).toBe(200);
  return JobListResponseSchema.parse(await res.json());
}

/**
 * The first page of GET /jobs. Each test starts with no jobs and makes a
 * few, so the first page holds them all.
 */
export async function listJobs(request: APIRequestContext): Promise<Job[]> {
  return (await listJobsPage(request)).jobs;
}

/**
 * Polls GET /jobs until the job exists and processing has stopped (it is
 * awaiting review, or failed), then returns it.
 */
export async function waitForProcessedJob(
  request: APIRequestContext,
  id: string,
): Promise<Job> {
  let job: Job | undefined;
  await expect
    .poll(
      async () => {
        job = (await listJobs(request)).find((j) => j.id === id);
        return job && PROCESSED_STATUSES.includes(job.status);
      },
      { timeout: FINAL_STATUS_TIMEOUT_MS },
    )
    .toBe(true);
  return job!;
}

/** GET /jobs/:id: the job with its steps and outputs. */
export async function getJob(
  request: APIRequestContext,
  id: string,
): Promise<JobDetail> {
  const res = await request.get(`${API_URL}/jobs/${id}`);
  expect(res.status(), await res.text()).toBe(200);
  return JobDetailResponseSchema.parse(await res.json()).job;
}

/** Polls GET /jobs/:id until the job's status is one of `statuses`. */
export async function waitForJobDetail(
  request: APIRequestContext,
  id: string,
  statuses: readonly JobStatus[] = PROCESSED_STATUSES,
): Promise<JobDetail> {
  let job: JobDetail | undefined;
  await expect
    .poll(
      async () => {
        const res = await request.get(`${API_URL}/jobs/${id}`);
        if (res.status() === 404) return false;
        expect(res.status()).toBe(200);
        job = JobDetailResponseSchema.parse(await res.json()).job;
        return statuses.includes(job.status);
      },
      { timeout: FINAL_STATUS_TIMEOUT_MS },
    )
    .toBe(true);
  return job!;
}

/** Polls GET /jobs/:id until the job is final (succeeded, rejected, failed). */
export function waitForFinalJobDetail(
  request: APIRequestContext,
  id: string,
): Promise<JobDetail> {
  return waitForJobDetail(request, id, FINAL_STATUSES);
}

/** POST /jobs/:id/review; returns the response for the caller to check. */
export function postReview(
  request: APIRequestContext,
  id: string,
  body: unknown,
) {
  return request.post(`${API_URL}/jobs/${id}/review`, { data: body });
}

/** Approves a job that is awaiting review; returns it, now succeeded. */
export async function approveJob(
  request: APIRequestContext,
  id: string,
): Promise<JobDetail> {
  const res = await postReview(request, id, { decision: 'approve' });
  expect(res.status(), await res.text()).toBe(200);
  return JobDetailResponseSchema.parse(await res.json()).job;
}

/** Rejects a job that is awaiting review; returns it, now rejected. */
export async function rejectJob(
  request: APIRequestContext,
  id: string,
  note: string,
): Promise<JobDetail> {
  const res = await postReview(request, id, { decision: 'reject', note });
  expect(res.status(), await res.text()).toBe(200);
  return JobDetailResponseSchema.parse(await res.json()).job;
}

/** An S3 "object created" event for an upload key in the e2e ingest bucket. */
function uploadEventBody(key: string): string {
  const stage = loadE2eStage();
  return JSON.stringify({
    Records: [
      {
        eventName: 'ObjectCreated:Post',
        s3: {
          bucket: { name: stage.ingestBucket },
          object: { key },
        },
      },
    ],
  });
}

/**
 * Sends a message with the developer's own sign-in: the test runner is
 * tooling, not an app, so it uses none of the stage's app roles
 * (add-aws-dev-environment design D10).
 */
async function sendToQueue(queueUrl: string, body: string): Promise<void> {
  const stage = loadE2eStage();
  const sqs = new SQSClient({
    region: stage.region,
    credentials: fromNodeProviderChain({ profile: AWS_PROFILE }),
  });
  try {
    await sqs.send(
      new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: body }),
    );
  } finally {
    sqs.destroy();
  }
}

/**
 * Sends an S3 "object created" event for a job's upload key to the e2e
 * queue by hand, as a redelivered or duplicated notification would arrive.
 */
export async function sendUploadEvent(jobId: string): Promise<void> {
  await sendToQueue(
    loadE2eStage().ingestQueueUrl,
    uploadEventBody(uploadKey(jobId)),
  );
}

/**
 * Puts an upload event straight on the e2e dead-letter queue, as if it had
 * failed every attempt: it is "set aside" without waiting for ten failures.
 * Returns the event's upload key.
 */
export async function sendSetAsideEvent(jobId: string): Promise<string> {
  const key = uploadKey(jobId);
  await sendToQueue(loadE2eStage().ingestDlqUrl, uploadEventBody(key));
  return key;
}
