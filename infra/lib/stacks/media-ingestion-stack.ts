import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import { HttpMethods } from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';

import { STAGES, type StageName } from '../config/stages.js';
import { AnalysisEvents } from '../constructs/analysis-events.js';
import { ApiLoadBalancer } from '../constructs/api-load-balancer.js';
import { ApiRole, WorkerRole } from '../constructs/app-roles.js';
import { type AppImages, AppServices } from '../constructs/app-services.js';
import { PrivateBucket } from '../constructs/private-bucket.js';
import { StageDatabase } from '../constructs/stage-database.js';
import { StageNetwork } from '../constructs/stage-network.js';
import { UploadIngestion } from '../constructs/upload-ingestion.js';
import { WebDistribution } from '../constructs/web-distribution.js';

/** What a deployed stage ships: the built web app and the app images. */
export interface DeployedAppSources {
  /** The built web app (`apps/web/dist/client`). */
  readonly webBuildDir: string;
  readonly images: AppImages;
}

export interface MediaIngestionStackProps extends StackProps {
  readonly stage: StageName;
  /** Required for a deployed stage (`staging`), unused for a local one. */
  readonly deployedApp?: DeployedAppSources;
}

/** The parts only a deployed stage has (add-staging-stage D1). */
export interface DeployedStageParts {
  readonly network: StageNetwork;
  readonly apiLoadBalancer: ApiLoadBalancer;
  readonly web: WebDistribution;
  readonly database: StageDatabase;
  readonly services: AppServices;
}

/**
 * Storage, upload events and app roles for one stage
 * (add-aws-dev-environment D2 to D5). A deployed stage also runs the apps,
 * their database and the public entry point in AWS (add-staging-stage).
 */
export class MediaIngestionStack extends Stack {
  readonly ingest: UploadIngestion;
  readonly mediaBucket: PrivateBucket;
  readonly analysis: AnalysisEvents;
  readonly apiRole: ApiRole;
  readonly workerRole: WorkerRole;
  /**
   * The only browser origin allowed to post uploads to the landing bucket
   * and to fetch HLS segments from the long-term bucket.
   */
  readonly webOrigin: string;
  readonly deployed?: DeployedStageParts;

  constructor(scope: Construct, id: string, props: MediaIngestionStackProps) {
    super(scope, id, props);
    const config = STAGES[props.stage];

    // A deployed stage's web origin is its CloudFront address, which needs
    // the load balancer first. Nothing here depends on the buckets, so no
    // cycle: the buckets' CORS rules point at the distribution.
    let entry:
      | {
          network: StageNetwork;
          apiLoadBalancer: ApiLoadBalancer;
          web: WebDistribution;
        }
      | undefined;
    if (config.deployed) {
      if (!props.deployedApp) {
        throw new Error(
          `The ${props.stage} stage needs the web build and app images (deployedApp)`,
        );
      }
      const network = new StageNetwork(this, 'Network');
      const apiLoadBalancer = new ApiLoadBalancer(this, 'ApiLoadBalancer', {
        vpc: network.vpc,
      });
      const web = new WebDistribution(this, 'Web', {
        apiLoadBalancer: apiLoadBalancer.loadBalancer,
        webBuildDir: props.deployedApp.webBuildDir,
      });
      entry = { network, apiLoadBalancer, web };
      this.webOrigin = web.url;
    } else {
      this.webOrigin = config.webOrigin;
    }

    this.ingest = new UploadIngestion(this, 'Ingest', {
      webOrigin: this.webOrigin,
    });
    // hls.js fetches segments with XHR, which needs CORS; <img>, <video> and
    // <audio> do not (add-processing-pipeline design D7, D12).
    this.mediaBucket = new PrivateBucket(this, 'MediaBucket', {
      cors: [
        {
          allowedOrigins: [this.webOrigin],
          allowedMethods: [HttpMethods.GET, HttpMethods.HEAD],
          allowedHeaders: ['Range'],
          maxAge: 3000,
        },
      ],
    });

    // Analysis jobs and their events are account-wide, so the stack's name
    // marks which stage they belong to (add-captions D2).
    const analysisJobPrefix = this.stackName;
    this.analysis = new AnalysisEvents(this, 'Analysis', {
      jobPrefix: analysisJobPrefix,
    });

    // Local stages: the developer's sign-in assumes the roles. Deployed: ECS
    // tasks do (add-staging-stage D5). Same permissions either way.
    const trust = config.deployed ? 'ecs-tasks' : 'account';
    this.apiRole = new ApiRole(this, 'ApiRole', {
      trust,
      ingestBucket: this.ingest.bucket,
      ingestQueue: this.ingest.queue,
      ingestDeadLetterQueue: this.ingest.deadLetterQueue,
      mediaBucket: this.mediaBucket,
    });
    this.workerRole = new WorkerRole(this, 'WorkerRole', {
      trust,
      ingestBucket: this.ingest.bucket,
      mediaBucket: this.mediaBucket,
      analysisQueue: this.analysis.queue,
      analysisJobPrefix,
    });

    if (config.deployed && entry && props.deployedApp) {
      const database = new StageDatabase(this, 'Database', {
        vpc: entry.network.vpc,
      });
      const services = new AppServices(this, 'Apps', {
        vpc: entry.network.vpc,
        loadBalancer: entry.apiLoadBalancer.loadBalancer,
        images: props.deployedApp.images,
        apiRole: this.apiRole,
        workerRole: this.workerRole,
        database: database.instance,
        databaseSecret: database.secret,
        temporal: config.temporal,
        webOrigin: this.webOrigin,
        ingestBucketName: this.ingest.bucket.bucketName,
        ingestQueueUrl: this.ingest.queue.queueUrl,
        ingestDlqUrl: this.ingest.deadLetterQueue.queueUrl,
        mediaBucketName: this.mediaBucket.bucketName,
        analysisEventsQueueUrl: this.analysis.queue.queueUrl,
        analysisJobPrefix,
      });
      this.deployed = { ...entry, database, services };
      // Printed by `pnpm infra:deploy staging` (add-staging-stage D10).
      new CfnOutput(this, 'StagingUrl', { value: this.webOrigin });
    }

    // Read by `pnpm infra:env` and the e2e config (design.md D8).
    const outputs = {
      IngestBucketName: this.ingest.bucket.bucketName,
      MediaBucketName: this.mediaBucket.bucketName,
      IngestQueueUrl: this.ingest.queue.queueUrl,
      IngestDlqUrl: this.ingest.deadLetterQueue.queueUrl,
      AnalysisEventsQueueUrl: this.analysis.queue.queueUrl,
      AnalysisJobPrefix: analysisJobPrefix,
      ApiRoleArn: this.apiRole.roleArn,
      WorkerRoleArn: this.workerRole.roleArn,
    };
    for (const [name, value] of Object.entries(outputs)) {
      new CfnOutput(this, name, { value });
    }
  }
}
