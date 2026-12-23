import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';

import {
  LOCAL_STAGE_NAMES,
  type LocalStageName,
  STAGES,
  stackNameFor,
} from '../lib/config/stages.js';
import { MediaIngestionStack } from '../lib/stacks/media-ingestion-stack.js';
import { arnOf, logicalId, objectsArnOf, resourceOf } from './support/cdk.js';

function synth(stage: LocalStageName) {
  const stack = new MediaIngestionStack(new App(), stackNameFor(stage), {
    stage,
  });
  return { stack, template: Template.fromStack(stack) };
}

// The constructs have their own tests; these check how one stage wires them.
// The staging stage has its own tests (staging-stack.spec.ts).
describe.each(LOCAL_STAGE_NAMES)('MediaIngestionStack (%s stage)', (stage) => {
  it("lets browser uploads in only from the stage's web origin", () => {
    const { stack, template } = synth(stage);

    expect(
      resourceOf(template, stack.ingest.bucket).Properties['CorsConfiguration'],
    ).toMatchObject({
      CorsRules: [{ AllowedOrigins: [STAGES[stage].webOrigin] }],
    });
  });

  it('has two private buckets, and two event queues each with a dead-letter queue', () => {
    const { template } = synth(stage);

    template.resourceCountIs('AWS::S3::Bucket', 2);
    template.resourceCountIs('AWS::SQS::Queue', 4);
    template.resourceCountIs('Custom::S3AutoDeleteObjects', 2);
  });

  it("gives MediaBucket no lifecycle rules, and lets only the stage's web origin read it", () => {
    const { stack, template } = synth(stage);
    const { Properties } = resourceOf(template, stack.mediaBucket);

    expect(Properties['LifecycleConfiguration']).toBeUndefined();
    expect(Properties['CorsConfiguration']).toEqual({
      CorsRules: [
        {
          AllowedOrigins: [STAGES[stage].webOrigin],
          AllowedMethods: ['GET', 'HEAD'],
          AllowedHeaders: ['Range'],
          MaxAge: 3000,
        },
      ],
    });
  });

  it("points each role at this stage's own resources", () => {
    const { stack, template } = synth(stage);
    const resourcesOf = (role: typeof stack.apiRole) =>
      (
        resourceOf(template, role).Properties['Policies'] as {
          PolicyDocument: { Statement: { Resource: unknown }[] };
        }[]
      ).flatMap((policy) =>
        policy.PolicyDocument.Statement.map((s) => s.Resource),
      );

    expect(resourcesOf(stack.apiRole)).toEqual([
      objectsArnOf(stack.ingest.bucket, 'uploads/*'),
      arnOf(stack.ingest.bucket),
      arnOf(stack.ingest.queue),
      objectsArnOf(stack.mediaBucket, 'jobs/*/outputs/*'),
      arnOf(stack.ingest.deadLetterQueue),
      arnOf(stack.ingest.queue),
    ]);
    expect(resourcesOf(stack.workerRole)).toEqual([
      objectsArnOf(stack.ingest.bucket, 'uploads/*'),
      objectsArnOf(stack.mediaBucket, 'jobs/*'),
      arnOf(stack.ingest.bucket),
      arnOf(stack.mediaBucket),
      {
        'Fn::Join': [
          '',
          expect.arrayContaining([
            `:transcription-job/${stack.stackName}-*`,
          ]) as unknown,
        ],
      },
      arnOf(stack.analysis.queue),
    ]);
  });

  it('outputs every name, URL and role ARN the apps need', () => {
    const { stack, template } = synth(stage);

    expect(template.toJSON()['Outputs']).toEqual({
      IngestBucketName: { Value: { Ref: logicalId(stack.ingest.bucket) } },
      MediaBucketName: { Value: { Ref: logicalId(stack.mediaBucket) } },
      IngestQueueUrl: { Value: { Ref: logicalId(stack.ingest.queue) } },
      IngestDlqUrl: {
        Value: { Ref: logicalId(stack.ingest.deadLetterQueue) },
      },
      AnalysisEventsQueueUrl: {
        Value: { Ref: logicalId(stack.analysis.queue) },
      },
      AnalysisJobPrefix: { Value: stack.stackName },
      ApiRoleArn: { Value: arnOf(stack.apiRole) },
      WorkerRoleArn: { Value: arnOf(stack.workerRole) },
    });
  });
});
