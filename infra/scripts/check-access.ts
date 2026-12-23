/**
 * `pnpm infra:check-access <stage>`: assume each app role the way the apps
 * do, attempt every action the spec allows or denies, and print a pass/fail
 * table (design.md D9). Exits 1 if any check fails.
 *
 * Safe against a stage whose apps are running: its test files are named
 * `uploads/check-access-…` (not a job ID, so the API ignores their events),
 * DeleteMessage uses a made-up receipt handle, ReceiveMessage hands any
 * message straight back, and everything it stores is removed at the end.
 * The one lasting effect: starting a move from the dead-letter queue returns
 * any set-aside events to the upload event queue, exactly as the API's redrive
 * does (add-processing-pipeline design D11). The API handles them again.
 */
import { randomUUID } from 'node:crypto';

import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  DeleteMessageCommand,
  GetQueueAttributesCommand,
  ListMessageMoveTasksCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
  StartMessageMoveTaskCommand,
} from '@aws-sdk/client-sqs';
import {
  GetTranscriptionJobCommand,
  TranscribeClient,
} from '@aws-sdk/client-transcribe';
import {
  fromNodeProviderChain,
  fromTemporaryCredentials,
} from '@aws-sdk/credential-providers';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import {
  isLocalStageName,
  LOCAL_STAGE_NAMES,
  stackNameFor,
  type StageName,
} from '../lib/config/stages.js';
import { queueArnOfUrl, regionOfQueueUrl } from './app-env.js';
import {
  type CheckResult,
  classifyError,
  classifyStatus,
  formatTable,
  type Outcome,
  passed,
} from './access-outcome.js';
import { readOutputsFile } from './outputs-file.js';
import { OUTPUTS_FILE } from './paths.js';

type CredentialProvider = ReturnType<typeof fromTemporaryCredentials>;

interface Check {
  role: string;
  action: string;
  expected: Outcome;
  /** Resolves with an outcome (HTTP checks) or nothing (SDK call succeeded). */
  run: () => Promise<Outcome | void>;
  allowedErrors?: readonly string[];
}

async function runCheck(check: Check): Promise<CheckResult> {
  const base = {
    role: check.role,
    action: check.action,
    expected: check.expected,
  };
  try {
    const outcome = await check.run();
    return { ...base, actual: outcome ?? 'allowed', detail: '' };
  } catch (err) {
    const e = err as Error;
    return {
      ...base,
      actual: classifyError(err, check.allowedErrors),
      detail: `${e.name}: ${e.message}`.split('\n')[0]!.slice(0, 120),
    };
  }
}

async function checkStage(stage: StageName): Promise<CheckResult[]> {
  const stackName = stackNameFor(stage);
  const outputs = readOutputsFile(OUTPUTS_FILE)[stackName];
  if (!outputs) {
    throw new Error(
      `No outputs for ${stackName}. Deploy it first: pnpm infra:deploy ${stage}`,
    );
  }
  const ingest = outputs['IngestBucketName']!;
  const media = outputs['MediaBucketName']!;
  const queueUrl = outputs['IngestQueueUrl']!;
  const dlqUrl = outputs['IngestDlqUrl']!;
  const analysisQueueUrl = outputs['AnalysisEventsQueueUrl']!;
  const analysisJobPrefix = outputs['AnalysisJobPrefix']!;
  const region = regionOfQueueUrl(queueUrl);
  const profile = process.env['AWS_PROFILE'] || 'default';
  const developer = fromNodeProviderChain({ profile });
  const asRole = (roleArn: string, session: string): CredentialProvider =>
    fromTemporaryCredentials({
      params: { RoleArn: roleArn, RoleSessionName: session },
      masterCredentials: developer,
      clientConfig: { region },
    });

  const apiCreds = asRole(outputs['ApiRoleArn']!, `check-access-api-${stage}`);
  const workerCreds = asRole(
    outputs['WorkerRoleArn']!,
    `check-access-worker-${stage}`,
  );
  const apiS3 = new S3Client({ region, credentials: apiCreds });
  const apiSqs = new SQSClient({ region, credentials: apiCreds });
  const workerS3 = new S3Client({ region, credentials: workerCreds });
  const workerSqs = new SQSClient({ region, credentials: workerCreds });
  const workerTranscribe = new TranscribeClient({
    region,
    credentials: workerCreds,
  });
  const developerS3 = new S3Client({ region, credentials: developer });

  const id = `check-access-${randomUUID()}`;
  const uploadKey = `uploads/${id}`;
  const jobKey = `jobs/${id}/source`;
  const outputKey = `jobs/${id}/outputs/check-access.txt`;
  const missing = randomUUID();
  const body = 'check-access';
  const head = (s3: S3Client, bucket: string, key: string) => () =>
    s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key })).then(() => {});
  const put = (s3: S3Client, bucket: string, key: string) => () =>
    s3
      .send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body }))
      .then(() => {});
  const remove = (s3: S3Client, bucket: string, key: string) => () =>
    s3
      .send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
      .then(() => {});

  const readTranscription = (prefix: string) => () =>
    workerTranscribe
      .send(
        new GetTranscriptionJobCommand({
          TranscriptionJobName: `${prefix}-captions-${missing}`,
        }),
      )
      .then(() => {});

  const checks: Check[] = [
    // --- API -----------------------------------------------------------
    {
      role: 'ApiRole',
      action: 'signed POST upload to ingest uploads/',
      expected: 'allowed',
      run: async () => {
        const { url, fields } = await createPresignedPost(apiS3, {
          Bucket: ingest,
          Key: uploadKey,
          Fields: { 'Content-Type': 'text/plain' },
          Conditions: [['content-length-range', 1, body.length]],
          Expires: 300,
        });
        const form = new FormData();
        for (const [k, v] of Object.entries(fields)) form.append(k, v);
        form.append('file', new Blob([body]));
        const res = await fetch(url, { method: 'POST', body: form });
        return classifyStatus(res.status);
      },
    },
    {
      role: 'ApiRole',
      action: 'HEAD an upload',
      expected: 'allowed',
      run: head(apiS3, ingest, uploadKey),
    },
    {
      role: 'ApiRole',
      action: 'HEAD a missing upload (404, not 403)',
      expected: 'not-found',
      run: head(apiS3, ingest, `uploads/${missing}`),
    },
    {
      role: 'ApiRole',
      action: 'receive upload events',
      expected: 'allowed',
      run: () =>
        apiSqs
          .send(
            new ReceiveMessageCommand({
              QueueUrl: queueUrl,
              MaxNumberOfMessages: 1,
              WaitTimeSeconds: 0,
              VisibilityTimeout: 0,
            }),
          )
          .then(() => {}),
    },
    {
      role: 'ApiRole',
      action: 'delete upload events',
      expected: 'allowed',
      allowedErrors: ['ReceiptHandleIsInvalid'],
      run: () =>
        apiSqs
          .send(
            new DeleteMessageCommand({
              QueueUrl: queueUrl,
              ReceiptHandle: 'check-access-not-a-receipt-handle',
            }),
          )
          .then(() => {}),
    },
    {
      role: 'ApiRole',
      action: 'store outside uploads/ in ingest',
      expected: 'denied',
      run: put(apiS3, ingest, `other/${id}`),
    },
    {
      role: 'ApiRole',
      action: 'delete an upload',
      expected: 'denied',
      run: remove(apiS3, ingest, uploadKey),
    },
    // (Sending to the event queue is allowed since the redrive: SQS moves
    // set-aside events as the caller, so the caller needs SendMessage on the
    // destination. Not checked here, to keep test messages out of the queue.)
    {
      role: 'ApiRole',
      action: 'count set-aside events',
      expected: 'allowed',
      run: () =>
        apiSqs
          .send(
            new GetQueueAttributesCommand({
              QueueUrl: dlqUrl,
              AttributeNames: ['ApproximateNumberOfMessages'],
            }),
          )
          .then(() => {}),
    },
    {
      role: 'ApiRole',
      action: 'peek at set-aside events',
      expected: 'allowed',
      run: () =>
        apiSqs
          .send(
            new ReceiveMessageCommand({
              QueueUrl: dlqUrl,
              MaxNumberOfMessages: 1,
              WaitTimeSeconds: 0,
              VisibilityTimeout: 0,
            }),
          )
          .then(() => {}),
    },
    {
      role: 'ApiRole',
      action: 'list moves from the dead-letter queue',
      expected: 'allowed',
      run: () =>
        apiSqs
          .send(
            new ListMessageMoveTasksCommand({
              SourceArn: queueArnOfUrl(dlqUrl),
            }),
          )
          .then(() => {}),
    },
    {
      role: 'ApiRole',
      action: 'move set-aside events back to the event queue',
      expected: 'allowed',
      // A move already running is refused, but only after access is checked.
      allowedErrors: ['UnsupportedOperation'],
      run: () =>
        apiSqs
          .send(
            new StartMessageMoveTaskCommand({
              SourceArn: queueArnOfUrl(dlqUrl),
              DestinationArn: queueArnOfUrl(queueUrl),
            }),
          )
          .then(() => {}),
    },
    {
      role: 'ApiRole',
      action: 'send to the dead-letter queue',
      expected: 'denied',
      run: () =>
        apiSqs
          .send(new SendMessageCommand({ QueueUrl: dlqUrl, MessageBody: body }))
          .then(() => {}),
    },
    {
      role: 'ApiRole',
      action: 'read a job source in the media bucket',
      expected: 'denied',
      run: head(apiS3, media, jobKey),
    },
    {
      role: 'ApiRole',
      action: 'store a job source in the media bucket',
      expected: 'denied',
      run: put(apiS3, media, jobKey),
    },
    // --- Worker --------------------------------------------------------
    {
      role: 'WorkerRole',
      action: 'copy an upload to media jobs/',
      expected: 'allowed',
      run: () =>
        workerS3
          .send(
            new CopyObjectCommand({
              Bucket: media,
              Key: jobKey,
              CopySource: `${ingest}/${uploadKey}`,
            }),
          )
          .then(() => {}),
    },
    {
      role: 'WorkerRole',
      action: 'HEAD a job file',
      expected: 'allowed',
      run: head(workerS3, media, jobKey),
    },
    {
      role: 'WorkerRole',
      action: 'store a job output',
      expected: 'allowed',
      run: put(workerS3, media, outputKey),
    },
    {
      role: 'ApiRole',
      action: 'read a job output via signed HTTPS URL',
      expected: 'allowed',
      run: async () => {
        const url = await getSignedUrl(
          apiS3,
          new GetObjectCommand({ Bucket: media, Key: outputKey }),
          { expiresIn: 60 },
        );
        return classifyStatus((await fetch(url)).status);
      },
    },
    {
      role: 'ApiRole',
      action: 'store a job output',
      expected: 'denied',
      run: put(apiS3, media, `${outputKey}-api`),
    },
    {
      role: 'WorkerRole',
      action: 'read a job file via signed HTTPS URL',
      expected: 'allowed',
      run: async () => {
        const url = await getSignedUrl(
          workerS3,
          new GetObjectCommand({ Bucket: media, Key: jobKey }),
          { expiresIn: 60 },
        );
        return classifyStatus((await fetch(url)).status);
      },
    },
    {
      role: 'WorkerRole',
      action: 'HEAD a missing upload (404, not 403)',
      expected: 'not-found',
      run: head(workerS3, ingest, `uploads/${missing}`),
    },
    {
      role: 'WorkerRole',
      action: 'HEAD a missing job file (404, not 403)',
      expected: 'not-found',
      run: head(workerS3, media, `jobs/${missing}/source`),
    },
    {
      role: 'WorkerRole',
      action: 'delete a promoted upload',
      expected: 'allowed',
      run: remove(workerS3, ingest, uploadKey),
    },
    {
      role: 'WorkerRole',
      action: 'receive upload events',
      expected: 'denied',
      run: () =>
        workerSqs
          .send(
            new ReceiveMessageCommand({
              QueueUrl: queueUrl,
              MaxNumberOfMessages: 1,
              WaitTimeSeconds: 0,
            }),
          )
          .then(() => {}),
    },
    {
      role: 'WorkerRole',
      action: 'delete a job file',
      expected: 'denied',
      run: remove(workerS3, media, jobKey),
    },
    {
      role: 'WorkerRole',
      action: 'store in ingest uploads/',
      expected: 'denied',
      run: put(workerS3, ingest, `uploads/${id}-worker`),
    },
    {
      role: 'WorkerRole',
      action: 'read outside jobs/ in media',
      expected: 'denied',
      run: head(workerS3, media, `other/${missing}`),
    },
    {
      role: 'WorkerRole',
      action: 'receive analysis events',
      expected: 'allowed',
      run: () =>
        workerSqs
          .send(
            new ReceiveMessageCommand({
              QueueUrl: analysisQueueUrl,
              MaxNumberOfMessages: 1,
              WaitTimeSeconds: 0,
              VisibilityTimeout: 0,
            }),
          )
          .then(() => {}),
    },
    {
      role: 'ApiRole',
      action: 'receive analysis events',
      expected: 'denied',
      run: () =>
        apiSqs
          .send(
            new ReceiveMessageCommand({
              QueueUrl: analysisQueueUrl,
              MaxNumberOfMessages: 1,
              WaitTimeSeconds: 0,
              VisibilityTimeout: 0,
            }),
          )
          .then(() => {}),
    },
    {
      role: 'WorkerRole',
      action: "read this stage's transcription",
      expected: 'allowed',
      // No such job, which Transcribe says only after access is checked.
      allowedErrors: ['BadRequestException', 'NotFoundException'],
      run: readTranscription(analysisJobPrefix),
    },
    {
      role: 'WorkerRole',
      action: "read another stage's transcription",
      expected: 'denied',
      run: readTranscription(`${analysisJobPrefix}other`),
    },
    // --- No app role ---------------------------------------------------
    {
      role: 'anonymous',
      action: 'read a job file without credentials',
      expected: 'denied',
      run: async () => {
        const url = `https://${media}.s3.${region}.amazonaws.com/${jobKey}`;
        return classifyStatus((await fetch(url)).status);
      },
    },
    {
      role: 'WorkerRole',
      action: 'read a job file via signed URL over plain HTTP',
      expected: 'denied',
      run: async () => {
        const url = await getSignedUrl(
          workerS3,
          new GetObjectCommand({ Bucket: media, Key: jobKey }),
          { expiresIn: 60 },
        );
        return classifyStatus(
          (await fetch(url.replace(/^https:/, 'http:'))).status,
        );
      },
    },
  ];

  const results: CheckResult[] = [];
  try {
    for (const check of checks) results.push(await runCheck(check));
  } finally {
    // The worker may not delete job files, so clean up as the developer.
    await Promise.allSettled([
      remove(developerS3, media, jobKey)(),
      remove(developerS3, media, outputKey)(),
      remove(developerS3, ingest, uploadKey)(),
    ]);
  }
  return results;
}

const stage = process.argv[2];
if (!stage || !isLocalStageName(stage)) {
  console.error(
    `Usage: pnpm infra:check-access <${LOCAL_STAGE_NAMES.join('|')}> (local stages only)`,
  );
  process.exit(2);
}
try {
  const results = await checkStage(stage);
  console.log(formatTable(results));
  const failed = results.filter((r) => !passed(r)).length;
  console.log(
    failed === 0
      ? `\nAll ${results.length} access checks passed for the ${stage} stage.`
      : `\n${failed} of ${results.length} access checks failed for the ${stage} stage.`,
  );
  process.exit(failed === 0 ? 0 : 1);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
