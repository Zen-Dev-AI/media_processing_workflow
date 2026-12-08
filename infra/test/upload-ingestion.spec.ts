import { Match, Template } from 'aws-cdk-lib/assertions';

import { UploadIngestion } from '../lib/constructs/upload-ingestion.js';
import { arnOf, logicalId, resourceOf, testStack } from './support/cdk.js';

const WEB_ORIGIN = 'http://localhost:3000';

function synth() {
  const stack = testStack();
  const ingest = new UploadIngestion(stack, 'Ingest', {
    webOrigin: WEB_ORIGIN,
  });
  return { ingest, template: Template.fromStack(stack) };
}

describe('UploadIngestion', () => {
  describe('landing bucket', () => {
    it('allows browser POST uploads only from the web origin', () => {
      const { ingest, template } = synth();

      expect(
        resourceOf(template, ingest.bucket).Properties['CorsConfiguration'],
      ).toEqual({
        CorsRules: [
          {
            AllowedOrigins: [WEB_ORIGIN],
            AllowedMethods: ['POST'],
            AllowedHeaders: ['*'],
            MaxAge: 3000,
          },
        ],
      });
    });

    it('expires every object after one day', () => {
      const { ingest, template } = synth();

      expect(
        resourceOf(template, ingest.bucket).Properties[
          'LifecycleConfiguration'
        ],
      ).toEqual({
        Rules: [
          {
            Id: 'expire-leftover-uploads',
            Status: 'Enabled',
            ExpirationInDays: 1,
          },
        ],
      });
    });

    it('sends object-created events under uploads/ to the queue', () => {
      const { ingest, template } = synth();

      template.resourceCountIs('Custom::S3BucketNotifications', 1);
      template.hasResourceProperties('Custom::S3BucketNotifications', {
        BucketName: { Ref: logicalId(ingest.bucket) },
        NotificationConfiguration: {
          QueueConfigurations: [
            {
              Events: ['s3:ObjectCreated:*'],
              Filter: {
                Key: { FilterRules: [{ Name: 'prefix', Value: 'uploads/' }] },
              },
              QueueArn: arnOf(ingest.queue),
            },
          ],
        },
      });
    });
  });

  describe('event queue', () => {
    it('hides a received event for 30 s and uses SQS-managed encryption', () => {
      const { ingest, template } = synth();
      const { Properties } = resourceOf(template, ingest.queue);

      expect(Properties['VisibilityTimeout']).toBe(30);
      expect(Properties['SqsManagedSseEnabled']).toBe(true);
    });

    it('moves an event to the dead-letter queue after 10 receives', () => {
      const { ingest, template } = synth();

      expect(
        resourceOf(template, ingest.queue).Properties['RedrivePolicy'],
      ).toEqual({
        deadLetterTargetArn: arnOf(ingest.deadLetterQueue),
        maxReceiveCount: 10,
      });
    });

    it('accepts messages only from the landing bucket via S3', () => {
      const { ingest, template } = synth();

      template.resourceCountIs('AWS::SQS::QueuePolicy', 1);
      template.hasResourceProperties('AWS::SQS::QueuePolicy', {
        Queues: [{ Ref: logicalId(ingest.queue) }],
        PolicyDocument: {
          Statement: [
            Match.objectLike({
              Effect: 'Allow',
              Principal: { Service: 's3.amazonaws.com' },
              Action: Match.arrayWith(['sqs:SendMessage']),
              Condition: {
                ArnLike: { 'aws:SourceArn': arnOf(ingest.bucket) },
              },
            }),
          ],
        },
      });
    });
  });

  it('keeps dead-lettered events for 14 days, encrypted', () => {
    const { ingest, template } = synth();
    const { Properties } = resourceOf(template, ingest.deadLetterQueue);

    expect(Properties['MessageRetentionPeriod']).toBe(14 * 24 * 60 * 60);
    expect(Properties['SqsManagedSseEnabled']).toBe(true);
  });

  it.each(['queue', 'deadLetterQueue'] as const)(
    'deletes the %s with its stack',
    (key) => {
      const { ingest, template } = synth();

      expect(resourceOf(template, ingest[key]).DeletionPolicy).toBe('Delete');
    },
  );
});
