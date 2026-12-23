import type { StageName } from '../lib/config/stages.js';
import { stackNameFor } from '../lib/config/stages.js';
import type { OutputsFile } from './outputs-file.js';

export type AppName = 'api' | 'worker';

/** Env values each app gets from a stage (design.md D6, D8). */
export type AppEnv = Record<AppName, Record<string, string>>;

const REQUIRED_OUTPUTS = [
  'IngestBucketName',
  'MediaBucketName',
  'IngestQueueUrl',
  'IngestDlqUrl',
  'AnalysisEventsQueueUrl',
  'AnalysisJobPrefix',
  'ApiRoleArn',
  'WorkerRoleArn',
] as const;

export class MissingStageOutputsError extends Error {
  constructor(stage: StageName, detail: string) {
    super(`${detail} Deploy the stage first: pnpm infra:deploy ${stage}`);
    this.name = 'MissingStageOutputsError';
  }
}

/**
 * The managed env keys for each app, from one stage's stack outputs. Each app
 * gets only the keys it reads, and its own role.
 */
export function appEnvFor(
  outputsFile: OutputsFile,
  stage: StageName,
  profile: string,
): AppEnv {
  const stackName = stackNameFor(stage);
  const outputs = outputsFile[stackName];
  if (!outputs) {
    throw new MissingStageOutputsError(
      stage,
      `No outputs for ${stackName} in infra/cdk-outputs.json.`,
    );
  }
  const missing = REQUIRED_OUTPUTS.filter((name) => !outputs[name]);
  if (missing.length > 0) {
    throw new MissingStageOutputsError(
      stage,
      `${stackName} outputs lack ${missing.join(', ')}.`,
    );
  }
  const get = (name: (typeof REQUIRED_OUTPUTS)[number]) => outputs[name]!;
  const region = regionOfQueueUrl(get('IngestQueueUrl'));
  const shared = { AWS_REGION: region, AWS_PROFILE: profile };

  return {
    api: {
      ...shared,
      AWS_ROLE_ARN: get('ApiRoleArn'),
      INGEST_BUCKET: get('IngestBucketName'),
      INGEST_QUEUE_URL: get('IngestQueueUrl'),
      INGEST_DLQ_URL: get('IngestDlqUrl'),
      MEDIA_BUCKET: get('MediaBucketName'),
    },
    worker: {
      ...shared,
      AWS_ROLE_ARN: get('WorkerRoleArn'),
      INGEST_BUCKET: get('IngestBucketName'),
      MEDIA_BUCKET: get('MediaBucketName'),
      ANALYSIS_EVENTS_QUEUE_URL: get('AnalysisEventsQueueUrl'),
      ANALYSIS_JOB_PREFIX: get('AnalysisJobPrefix'),
    },
  };
}

/**
 * `https://sqs.<region>.amazonaws.com/<account>/<name>` ->
 * `arn:aws:sqs:<region>:<account>:<name>` (standard AWS partition).
 */
export function queueArnOfUrl(queueUrl: string): string {
  const match =
    /^https:\/\/sqs\.([a-z0-9-]+)\.amazonaws\.com\/(\d{12})\/([\w-]+)$/.exec(
      queueUrl,
    );
  if (!match) throw new Error(`Not an SQS queue URL: ${queueUrl}`);
  const [, region, account, name] = match;
  return `arn:aws:sqs:${region}:${account}:${name}`;
}

/** `https://sqs.<region>.amazonaws.com/<account>/<name>` -> `<region>`. */
export function regionOfQueueUrl(queueUrl: string): string {
  const region = /^https:\/\/sqs\.([a-z0-9-]+)\.amazonaws\.com\//.exec(
    queueUrl,
  )?.[1];
  if (!region) throw new Error(`Not an SQS queue URL: ${queueUrl}`);
  return region;
}
