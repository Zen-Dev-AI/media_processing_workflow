import { Template } from 'aws-cdk-lib/assertions';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { Queue } from 'aws-cdk-lib/aws-sqs';

import {
  ApiRole,
  type AppRoleTrust,
  WorkerRole,
} from '../lib/constructs/app-roles.js';
import { JOB_OUTPUTS_PATTERN } from '../lib/constructs/prefixes.js';
import {
  arnOf,
  logicalId,
  objectsArnOf,
  resourceOf,
  testStack,
} from './support/cdk.js';

function synth(trust: AppRoleTrust = 'account') {
  const stack = testStack();
  const ingestBucket = new Bucket(stack, 'IngestBucket');
  const mediaBucket = new Bucket(stack, 'MediaBucket');
  const ingestQueue = new Queue(stack, 'IngestQueue');
  const ingestDeadLetterQueue = new Queue(stack, 'IngestDlq');
  const analysisQueue = new Queue(stack, 'AnalysisQueue');
  const apiRole = new ApiRole(stack, 'ApiRole', {
    trust,
    ingestBucket,
    ingestQueue,
    ingestDeadLetterQueue,
    mediaBucket,
  });
  const workerRole = new WorkerRole(stack, 'WorkerRole', {
    trust,
    ingestBucket,
    mediaBucket,
    analysisQueue,
    analysisJobPrefix: 'MediaIngestion-dev',
  });
  return {
    ingestBucket,
    mediaBucket,
    ingestQueue,
    ingestDeadLetterQueue,
    analysisQueue,
    apiRole,
    workerRole,
    template: Template.fromStack(stack),
  };
}

function listUnderPrefix(sid: string, bucket: Bucket, prefix: string) {
  return {
    Sid: sid,
    Effect: 'Allow',
    Action: 's3:ListBucket',
    Resource: arnOf(bucket),
    Condition: { StringLike: { 's3:prefix': [`${prefix}*`] } },
  };
}

// Pinned exactly: widening a statement (an extra action, a `*` resource, a
// dropped condition) must show up as a failing test.
describe('ApiRole', () => {
  it('may only sign and inspect uploads, receive upload events, read outputs and redrive set-aside events', () => {
    const {
      apiRole,
      ingestBucket,
      ingestQueue,
      ingestDeadLetterQueue,
      mediaBucket,
      template,
    } = synth();

    expect(resourceOf(template, apiRole).Properties['Policies']).toEqual([
      {
        PolicyName: 'access',
        PolicyDocument: {
          Version: '2012-10-17',
          Statement: [
            {
              Sid: 'SignAndInspectUploads',
              Effect: 'Allow',
              Action: ['s3:PutObject', 's3:GetObject'],
              Resource: objectsArnOf(ingestBucket, 'uploads/*'),
            },
            listUnderPrefix('ReportMissingUploads', ingestBucket, 'uploads/'),
            {
              Sid: 'ReceiveUploadEvents',
              Effect: 'Allow',
              Action: ['sqs:ReceiveMessage', 'sqs:DeleteMessage'],
              Resource: arnOf(ingestQueue),
            },
            {
              Sid: 'ReadJobOutputs',
              Effect: 'Allow',
              Action: 's3:GetObject',
              Resource: objectsArnOf(mediaBucket, 'jobs/*/outputs/*'),
            },
            {
              Sid: 'InspectAndRedriveSetAsideEvents',
              Effect: 'Allow',
              Action: [
                'sqs:ReceiveMessage',
                'sqs:DeleteMessage',
                'sqs:GetQueueAttributes',
                'sqs:StartMessageMoveTask',
                'sqs:ListMessageMoveTasks',
              ],
              Resource: arnOf(ingestDeadLetterQueue),
            },
            {
              Sid: 'ReturnSetAsideEvents',
              Effect: 'Allow',
              Action: 'sqs:SendMessage',
              Resource: arnOf(ingestQueue),
            },
          ],
        },
      },
    ]);
  });
});

// IAM resource wildcards: `*` matches any run of characters, `/` included.
function iamPatternMatches(pattern: string, key: string): boolean {
  const regex = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${regex}$`).test(key);
}

describe('the API job outputs pattern', () => {
  const JOB = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';

  it.each([
    `jobs/${JOB}/outputs/thumbnail.jpg`,
    `jobs/${JOB}/outputs/hls/360p/segment_00000.ts`,
  ])('covers %s', (key) => {
    expect(iamPatternMatches(JOB_OUTPUTS_PATTERN, key)).toBe(true);
  });

  it.each([`jobs/${JOB}/source`, `uploads/${JOB}`, `jobs/${JOB}/outputs`])(
    'does not cover %s',
    (key) => {
      expect(iamPatternMatches(JOB_OUTPUTS_PATTERN, key)).toBe(false);
    },
  );
});

describe('WorkerRole', () => {
  it('may only move uploads into job storage, read job files and analyse them for its stage', () => {
    const { workerRole, ingestBucket, mediaBucket, analysisQueue, template } =
      synth();

    expect(resourceOf(template, workerRole).Properties['Policies']).toEqual([
      {
        PolicyName: 'access',
        PolicyDocument: {
          Version: '2012-10-17',
          Statement: [
            {
              Sid: 'ReadAndRemoveUploads',
              Effect: 'Allow',
              Action: ['s3:GetObject', 's3:DeleteObject'],
              Resource: objectsArnOf(ingestBucket, 'uploads/*'),
            },
            {
              Sid: 'StoreAndReadJobFiles',
              Effect: 'Allow',
              Action: ['s3:PutObject', 's3:GetObject'],
              Resource: objectsArnOf(mediaBucket, 'jobs/*'),
            },
            listUnderPrefix('ReportMissingUploads', ingestBucket, 'uploads/'),
            listUnderPrefix('ReportMissingJobFiles', mediaBucket, 'jobs/'),
            {
              Sid: 'TranscribeJobAudio',
              Effect: 'Allow',
              Action: [
                'transcribe:StartTranscriptionJob',
                'transcribe:GetTranscriptionJob',
                'transcribe:DeleteTranscriptionJob',
              ],
              // The `-` ends the stage's name, so `dev` can't match `dev2`.
              Resource: {
                'Fn::Join': [
                  '',
                  [
                    'arn:',
                    { Ref: 'AWS::Partition' },
                    ':transcribe:',
                    { Ref: 'AWS::Region' },
                    ':',
                    { Ref: 'AWS::AccountId' },
                    ':transcription-job/MediaIngestion-dev-*',
                  ],
                ],
              },
            },
            {
              Sid: 'ReceiveAnalysisEvents',
              Effect: 'Allow',
              Action: ['sqs:ReceiveMessage', 'sqs:DeleteMessage'],
              Resource: arnOf(analysisQueue),
            },
          ],
        },
      },
    ]);
  });
});

describe.each(['apiRole', 'workerRole'] as const)('%s', (key) => {
  it('can be assumed only by identities in this account', () => {
    const roles = synth();

    expect(
      resourceOf(roles.template, roles[key]).Properties[
        'AssumeRolePolicyDocument'
      ],
    ).toEqual({
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Action: 'sts:AssumeRole',
          Principal: {
            AWS: {
              'Fn::Join': [
                '',
                [
                  'arn:',
                  { Ref: 'AWS::Partition' },
                  ':iam::',
                  { Ref: 'AWS::AccountId' },
                  ':root',
                ],
              ],
            },
          },
        },
      ],
    });
  });

  it('can be assumed only by ECS tasks of this account in a deployed stage (add-staging-stage D5)', () => {
    const roles = synth('ecs-tasks');

    expect(
      resourceOf(roles.template, roles[key]).Properties[
        'AssumeRolePolicyDocument'
      ],
    ).toEqual({
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Action: 'sts:AssumeRole',
          Principal: { Service: 'ecs-tasks.amazonaws.com' },
          Condition: {
            StringEquals: { 'aws:SourceAccount': { Ref: 'AWS::AccountId' } },
            ArnLike: {
              'aws:SourceArn': {
                'Fn::Join': [
                  '',
                  [
                    'arn:',
                    { Ref: 'AWS::Partition' },
                    ':ecs:',
                    { Ref: 'AWS::Region' },
                    ':',
                    { Ref: 'AWS::AccountId' },
                    ':*',
                  ],
                ],
              },
            },
          },
        },
      ],
    });
  });

  it('gets the same permissions whoever it trusts', () => {
    const local = synth('account');
    const deployed = synth('ecs-tasks');

    expect(
      resourceOf(deployed.template, deployed[key]).Properties['Policies'],
    ).toEqual(resourceOf(local.template, local[key]).Properties['Policies']);
  });

  it('gets no access beyond its inline policy', () => {
    const roles = synth();
    const id = logicalId(roles[key]);

    expect(
      resourceOf(roles.template, roles[key]).Properties['ManagedPolicyArns'],
    ).toBeUndefined();
    const attached = roles.template.findResources('AWS::IAM::Policy', {
      Properties: { Roles: [{ Ref: id }] },
    });
    expect(attached).toEqual({});
  });
});
