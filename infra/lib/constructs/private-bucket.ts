import { RemovalPolicy } from 'aws-cdk-lib';
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
  type BucketProps,
} from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';

/** Settings a `PrivateBucket` always has; callers cannot loosen them. */
type FixedSettings =
  | 'blockPublicAccess'
  | 'enforceSSL'
  | 'encryption'
  | 'versioned'
  | 'removalPolicy'
  | 'autoDeleteObjects';

export type PrivateBucketProps = Omit<BucketProps, FixedSettings>;

/**
 * A bucket for a disposable stage: no public access, TLS only, S3-managed
 * encryption, no versions, and deleted with its stack even when it still
 * holds files (a CDK helper Lambda empties it first).
 * See design.md D3 and D5.
 */
export class PrivateBucket extends Bucket {
  constructor(scope: Construct, id: string, props: PrivateBucketProps = {}) {
    super(scope, id, {
      ...props,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: BucketEncryption.S3_MANAGED,
      versioned: false,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
  }
}
