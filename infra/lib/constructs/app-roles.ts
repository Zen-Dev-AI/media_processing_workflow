import {
  AccountRootPrincipal,
  Effect,
  PolicyDocument,
  PolicyStatement,
  Role,
} from 'aws-cdk-lib/aws-iam';
import type { IBucket } from 'aws-cdk-lib/aws-s3';
import type { IQueue } from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';

import { JOBS_PREFIX, UPLOADS_PREFIX } from './prefixes.js';

/*
 * One role per app, each allowed only the S3 and SQS actions its app performs.
 * Statements are written out by hand (no grant helpers) so the exact access
 * is visible here and pinned by tests. See design.md D4.
 *
 * Trust: any identity in this account that IAM lets call sts:AssumeRole
 * (the developer's SSO role). A deployed stage swaps in ECS tasks.
 */

export interface ApiRoleProps {
  readonly ingestBucket: IBucket;
  readonly ingestQueue: IQueue;
}

export class ApiRole extends Role {
  constructor(scope: Construct, id: string, props: ApiRoleProps) {
    super(scope, id, {
      assumedBy: new AccountRootPrincipal(),
      description: 'Media API: sign uploads and receive upload events',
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
          ],
        }),
      },
    });
  }
}

export interface WorkerRoleProps {
  readonly ingestBucket: IBucket;
  readonly mediaBucket: IBucket;
}

export class WorkerRole extends Role {
  constructor(scope: Construct, id: string, props: WorkerRoleProps) {
    super(scope, id, {
      assumedBy: new AccountRootPrincipal(),
      description: 'Media worker: move uploads into job storage and read them',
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
