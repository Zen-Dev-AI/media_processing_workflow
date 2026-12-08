import { Duration } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';

import { PrivateBucket } from '../lib/constructs/private-bucket.js';
import {
  arnOf,
  logicalId,
  objectsArnOf,
  resourceOf,
  testStack,
} from './support/cdk.js';

function synth() {
  const stack = testStack();
  const bucket = new PrivateBucket(stack, 'Bucket', {
    lifecycleRules: [{ expiration: Duration.days(1) }],
  });
  return { bucket, template: Template.fromStack(stack) };
}

describe('PrivateBucket', () => {
  it('blocks all public access', () => {
    const { bucket, template } = synth();

    expect(
      resourceOf(template, bucket).Properties['PublicAccessBlockConfiguration'],
    ).toEqual({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
  });

  it('denies every request that does not use TLS', () => {
    const { bucket, template } = synth();

    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: [
          {
            Effect: 'Deny',
            Principal: { AWS: '*' },
            Action: 's3:*',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
            Resource: [arnOf(bucket), objectsArnOf(bucket, '*')],
          },
          // The auto-delete helper's access (see the next tests).
          Match.anyValue(),
        ],
      },
    });
  });

  it('encrypts with S3-managed keys and keeps no versions', () => {
    const { bucket, template } = synth();
    const { Properties } = resourceOf(template, bucket);

    expect(Properties['BucketEncryption']).toEqual({
      ServerSideEncryptionConfiguration: [
        { ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } },
      ],
    });
    expect(Properties['VersioningConfiguration']).toBeUndefined();
  });

  it('is deleted with its stack, emptied first', () => {
    const { bucket, template } = synth();

    expect(resourceOf(template, bucket).DeletionPolicy).toBe('Delete');
    template.hasResourceProperties('Custom::S3AutoDeleteObjects', {
      BucketName: { Ref: logicalId(bucket) },
    });
    template.resourceCountIs('Custom::S3AutoDeleteObjects', 1);
  });

  it('keeps the settings callers pass', () => {
    const { bucket, template } = synth();

    expect(
      resourceOf(template, bucket).Properties['LifecycleConfiguration'],
    ).toEqual({ Rules: [{ Status: 'Enabled', ExpirationInDays: 1 }] });
  });
});
