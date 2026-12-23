import { Match, Template } from 'aws-cdk-lib/assertions';

import { AnalysisEvents } from '../lib/constructs/analysis-events.js';
import { arnOf, logicalId, resourceOf, testStack } from './support/cdk.js';

function synth() {
  const stack = testStack();
  const analysis = new AnalysisEvents(stack, 'Analysis', {
    jobPrefix: 'MediaIngestion-dev',
  });
  return { analysis, template: Template.fromStack(stack) };
}

describe('AnalysisEvents', () => {
  it("queues only this stage's Transcribe jobs, once they end", () => {
    const { analysis, template } = synth();

    template.resourceCountIs('AWS::Events::Rule', 1);
    const rule = resourceOf(template, analysis.transcribeRule).Properties;
    expect(rule['EventPattern']).toEqual({
      source: ['aws.transcribe'],
      'detail-type': ['Transcribe Job State Change'],
      detail: {
        // The `-` ends the stage's name, so `dev` can't match `dev2`.
        TranscriptionJobName: [{ prefix: 'MediaIngestion-dev-' }],
        TranscriptionJobStatus: ['COMPLETED', 'FAILED'],
      },
    });
    expect(rule['Targets']).toEqual([
      expect.objectContaining({ Arn: arnOf(analysis.queue) }),
    ]);
  });

  it('accepts messages only from that rule', () => {
    const { analysis, template } = synth();

    template.resourceCountIs('AWS::SQS::QueuePolicy', 1);
    template.hasResourceProperties('AWS::SQS::QueuePolicy', {
      Queues: [{ Ref: logicalId(analysis.queue) }],
      PolicyDocument: {
        Statement: [
          Match.objectLike({
            Effect: 'Allow',
            Principal: { Service: 'events.amazonaws.com' },
            Action: Match.arrayWith(['sqs:SendMessage']),
            Condition: {
              ArnEquals: { 'aws:SourceArn': arnOf(analysis.transcribeRule) },
            },
          }),
        ],
      },
    });
  });

  it('moves an event to the dead-letter queue after 5 receives', () => {
    const { analysis, template } = synth();

    expect(
      resourceOf(template, analysis.queue).Properties['RedrivePolicy'],
    ).toEqual({
      deadLetterTargetArn: arnOf(analysis.deadLetterQueue),
      maxReceiveCount: 5,
    });
  });

  it.each(['queue', 'deadLetterQueue'] as const)(
    'encrypts the %s and deletes it with its stack',
    (key) => {
      const { analysis, template } = synth();
      const resource = resourceOf(template, analysis[key]);

      expect(resource.Properties['SqsManagedSseEnabled']).toBe(true);
      expect(resource.DeletionPolicy).toBe('Delete');
    },
  );
});
