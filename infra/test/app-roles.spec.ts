import { Template } from 'aws-cdk-lib/assertions';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { Queue } from 'aws-cdk-lib/aws-sqs';

import { ApiRole, WorkerRole } from '../lib/constructs/app-roles.js';
import {
  arnOf,
  logicalId,
  objectsArnOf,
  resourceOf,
  testStack,
} from './support/cdk.js';

function synth() {
  const stack = testStack();
  const ingestBucket = new Bucket(stack, 'IngestBucket');
  const mediaBucket = new Bucket(stack, 'MediaBucket');
  const ingestQueue = new Queue(stack, 'IngestQueue');
  const apiRole = new ApiRole(stack, 'ApiRole', { ingestBucket, ingestQueue });
  const workerRole = new WorkerRole(stack, 'WorkerRole', {
    ingestBucket,
    mediaBucket,
  });
  return {
    ingestBucket,
    mediaBucket,
    ingestQueue,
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
  it('may only sign and inspect uploads, and receive upload events', () => {
    const { apiRole, ingestBucket, ingestQueue, template } = synth();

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
          ],
        },
      },
    ]);
  });
});

describe('WorkerRole', () => {
  it('may only move uploads into job storage and read job files', () => {
    const { workerRole, ingestBucket, mediaBucket, template } = synth();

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
