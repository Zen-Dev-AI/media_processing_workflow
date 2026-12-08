import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import { HttpMethods } from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';

import type { StageName } from '../config/stages.js';
import { ApiRole, WorkerRole } from '../constructs/app-roles.js';
import { PrivateBucket } from '../constructs/private-bucket.js';
import { UploadIngestion } from '../constructs/upload-ingestion.js';

export interface MediaIngestionStackProps extends StackProps {
  readonly stage: StageName;
  /**
   * The only browser origin allowed to post uploads to the landing bucket
   * and to fetch HLS segments from the long-term bucket.
   */
  readonly webOrigin: string;
}

/**
 * Storage, upload events and app roles for one stage.
 * See openspec/changes/add-aws-dev-environment/design.md (D2 to D5).
 */
export class MediaIngestionStack extends Stack {
  readonly ingest: UploadIngestion;
  readonly mediaBucket: PrivateBucket;
  readonly apiRole: ApiRole;
  readonly workerRole: WorkerRole;

  constructor(scope: Construct, id: string, props: MediaIngestionStackProps) {
    super(scope, id, props);

    this.ingest = new UploadIngestion(this, 'Ingest', {
      webOrigin: props.webOrigin,
    });
    // hls.js fetches segments with XHR, which needs CORS; <img>, <video> and
    // <audio> do not (add-processing-pipeline design D7, D12).
    this.mediaBucket = new PrivateBucket(this, 'MediaBucket', {
      cors: [
        {
          allowedOrigins: [props.webOrigin],
          allowedMethods: [HttpMethods.GET, HttpMethods.HEAD],
          allowedHeaders: ['Range'],
          maxAge: 3000,
        },
      ],
    });

    this.apiRole = new ApiRole(this, 'ApiRole', {
      ingestBucket: this.ingest.bucket,
      ingestQueue: this.ingest.queue,
      ingestDeadLetterQueue: this.ingest.deadLetterQueue,
      mediaBucket: this.mediaBucket,
    });
    this.workerRole = new WorkerRole(this, 'WorkerRole', {
      ingestBucket: this.ingest.bucket,
      mediaBucket: this.mediaBucket,
    });

    // Read by `pnpm infra:env` and the e2e config (design.md D8).
    const outputs = {
      IngestBucketName: this.ingest.bucket.bucketName,
      MediaBucketName: this.mediaBucket.bucketName,
      IngestQueueUrl: this.ingest.queue.queueUrl,
      IngestDlqUrl: this.ingest.deadLetterQueue.queueUrl,
      ApiRoleArn: this.apiRole.roleArn,
      WorkerRoleArn: this.workerRole.roleArn,
    };
    for (const [name, value] of Object.entries(outputs)) {
      new CfnOutput(this, name, { value });
    }
  }
}
