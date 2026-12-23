import { Stack } from 'aws-cdk-lib';
import {
  AccountRootPrincipal,
  Effect,
  type IPrincipal,
  PolicyDocument,
  PolicyStatement,
  Role,
  ServicePrincipal,
} from 'aws-cdk-lib/aws-iam';
import type { IBucket } from 'aws-cdk-lib/aws-s3';
import type { IQueue } from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';

import {
  JOB_OUTPUTS_PATTERN,
  JOBS_PREFIX,
  UPLOADS_PREFIX,
} from './prefixes.js';

/*
 * One role per app, each allowed only the S3 and SQS actions its app performs.
 * Statements are written out by hand (no grant helpers) so the exact access
 * is visible here and pinned by tests. See design.md D4.
 *
 * Trust (add-staging-stage D5): in a local stage, any identity in this
 * account that IAM lets call sts:AssumeRole (the developer's SSO role); in a
 * deployed stage, ECS tasks of this account. The permissions are the same.
 */

/** Who may assume an app role. */
export type AppRoleTrust = 'account' | 'ecs-tasks';

function trustedPrincipal(scope: Construct, trust: AppRoleTrust): IPrincipal {
  if (trust === 'account') {
    return new AccountRootPrincipal();
  }
  // Only ECS tasks of this account, in this region: guards against another
  // account's ECS using the role (confused deputy).
  const { account, region, partition } = Stack.of(scope);
  return new ServicePrincipal('ecs-tasks.amazonaws.com').withConditions({
    StringEquals: { 'aws:SourceAccount': account },
    ArnLike: { 'aws:SourceArn': `arn:${partition}:ecs:${region}:${account}:*` },
  });
}

export interface ApiRoleProps {
  readonly trust: AppRoleTrust;
  readonly ingestBucket: IBucket;
  readonly ingestQueue: IQueue;
  /** Where upload events go after failing on every attempt. */
  readonly ingestDeadLetterQueue: IQueue;
  readonly mediaBucket: IBucket;
}

export class ApiRole extends Role {
  constructor(scope: Construct, id: string, props: ApiRoleProps) {
    super(scope, id, {
      assumedBy: trustedPrincipal(scope, props.trust),
      description:
        'Media API: sign uploads, receive upload events, read job outputs and redrive set-aside events',
      inlinePolicies: {
        access: new PolicyDocument({
          statements: [
            // Signing counts as acting: a signed upload works only if the
            // signer may PutObject. GetObject covers HEAD on an upload.
            allow(
              'SignAndInspectUploads',
              ['s3:PutObject', 's3:GetObject'],
              [props.ingestBucket.arnForObjects(`${UPLOADS_PREFIX}*`)],
            ),
            listUnderPrefix(
              'ReportMissingUploads',
              props.ingestBucket,
              UPLOADS_PREFIX,
            ),
            allow(
              'ReceiveUploadEvents',
              ['sqs:ReceiveMessage', 'sqs:DeleteMessage'],
              [props.ingestQueue.queueArn],
            ),
            // Sign read links to outputs and read HLS playlists. Sources
            // (jobs/<id>/source) stay out of reach, and the API never writes.
            allow(
              'ReadJobOutputs',
              ['s3:GetObject'],
              [props.mediaBucket.arnForObjects(JOB_OUTPUTS_PATTERN)],
            ),
            // List set-aside events without removing them (receive with a
            // zero visibility timeout), count them, and move them back.
            // StartMessageMoveTask runs as the caller, so the caller needs
            // receive and delete on the source and send on the destination
            // (design D11).
            allow(
              'InspectAndRedriveSetAsideEvents',
              [
                'sqs:ReceiveMessage',
                'sqs:DeleteMessage',
                'sqs:GetQueueAttributes',
                'sqs:StartMessageMoveTask',
                'sqs:ListMessageMoveTasks',
              ],
              [props.ingestDeadLetterQueue.queueArn],
            ),
            allow(
              'ReturnSetAsideEvents',
              ['sqs:SendMessage'],
              [props.ingestQueue.queueArn],
            ),
          ],
        }),
      },
    });
  }
}

export interface WorkerRoleProps {
  readonly trust: AppRoleTrust;
  readonly ingestBucket: IBucket;
  readonly mediaBucket: IBucket;
  /** Where analysis services report that a job has ended (add-captions D2). */
  readonly analysisQueue: IQueue;
  /** Prefix of this stage's analysis job names, without the trailing `-`. */
  readonly analysisJobPrefix: string;
}

export class WorkerRole extends Role {
  constructor(scope: Construct, id: string, props: WorkerRoleProps) {
    const { account, region, partition } = Stack.of(scope);
    super(scope, id, {
      assumedBy: trustedPrincipal(scope, props.trust),
      description:
        'Media worker: move uploads into job storage, read them and have them analysed',
      inlinePolicies: {
        access: new PolicyDocument({
          statements: [
            // Copy source, then delete once the copy exists.
            allow(
              'ReadAndRemoveUploads',
              ['s3:GetObject', 's3:DeleteObject'],
              [props.ingestBucket.arnForObjects(`${UPLOADS_PREFIX}*`)],
            ),
            // Copy target; GetObject covers HEAD and the signed read URL
            // ffprobe uses. No delete: job files outlive the job.
            allow(
              'StoreAndReadJobFiles',
              ['s3:PutObject', 's3:GetObject'],
              [props.mediaBucket.arnForObjects(`${JOBS_PREFIX}*`)],
            ),
            listUnderPrefix(
              'ReportMissingUploads',
              props.ingestBucket,
              UPLOADS_PREFIX,
            ),
            listUnderPrefix(
              'ReportMissingJobFiles',
              props.mediaBucket,
              JOBS_PREFIX,
            ),
            // Only this stage's jobs: names are account-wide. Transcribe
            // reads and writes S3 with the caller's own access, so it gets
            // no role of its own (add-captions D7).
            allow(
              'TranscribeJobAudio',
              [
                'transcribe:StartTranscriptionJob',
                'transcribe:GetTranscriptionJob',
                'transcribe:DeleteTranscriptionJob',
              ],
              [
                `arn:${partition}:transcribe:${region}:${account}:transcription-job/${props.analysisJobPrefix}-*`,
              ],
            ),
            allow(
              'ReceiveAnalysisEvents',
              ['sqs:ReceiveMessage', 'sqs:DeleteMessage'],
              [props.analysisQueue.queueArn],
            ),
          ],
        }),
      },
    });
  }
}

function allow(
  sid: string,
  actions: string[],
  resources: string[],
): PolicyStatement {
  return new PolicyStatement({ sid, effect: Effect.ALLOW, actions, resources });
}

/**
 * With s3:ListBucket, S3 answers a HEAD on a missing key with 404 instead
 * of 403, so the apps can tell a missing file from a permission problem.
 * Restricted to the app's prefix; the spike (design.md D12) checks that the
 * condition still yields 404.
 */
function listUnderPrefix(
  sid: string,
  bucket: IBucket,
  prefix: string,
): PolicyStatement {
  return new PolicyStatement({
    sid,
    effect: Effect.ALLOW,
    actions: ['s3:ListBucket'],
    resources: [bucket.bucketArn],
    conditions: { StringLike: { 's3:prefix': [`${prefix}*`] } },
  });
}
