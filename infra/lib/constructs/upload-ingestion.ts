import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import { EventType, HttpMethods } from 'aws-cdk-lib/aws-s3';
import { SqsDestination } from 'aws-cdk-lib/aws-s3-notifications';
import { Queue, QueueEncryption } from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';

import { UPLOADS_PREFIX } from './prefixes.js';
import { PrivateBucket } from './private-bucket.js';

export interface UploadIngestionProps {
  /** The only browser origin allowed to post uploads to the landing bucket. */
  readonly webOrigin: string;
}

/**
 * The landing bucket browsers upload to, and the queue that receives an
 * event for every finished upload under `uploads/`. Events that keep failing
 * move to a dead-letter queue. See design.md D3.
 */
export class UploadIngestion extends Construct {
  readonly bucket: PrivateBucket;
  readonly queue: Queue;
  readonly deadLetterQueue: Queue;

  constructor(scope: Construct, id: string, props: UploadIngestionProps) {
    super(scope, id);

    this.deadLetterQueue = new Queue(this, 'Dlq', {
      encryption: QueueEncryption.SQS_MANAGED,
      retentionPeriod: Duration.days(14),
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.queue = new Queue(this, 'Queue', {
      encryption: QueueEncryption.SQS_MANAGED,
      visibilityTimeout: Duration.seconds(30),
      deadLetterQueue: { queue: this.deadLetterQueue, maxReceiveCount: 10 },
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.bucket = new PrivateBucket(this, 'Bucket', {
      lifecycleRules: [
        { id: 'expire-leftover-uploads', expiration: Duration.days(1) },
      ],
      cors: [
        {
          allowedOrigins: [props.webOrigin],
          allowedMethods: [HttpMethods.POST],
          allowedHeaders: ['*'],
          maxAge: 3000,
        },
      ],
    });

    // CDK adds the queue policy that lets only this bucket send events, and
    // a helper Lambda that saves the notification after that policy exists.
    this.bucket.addEventNotification(
      EventType.OBJECT_CREATED,
      new SqsDestination(this.queue),
      { prefix: UPLOADS_PREFIX },
    );
  }
}
