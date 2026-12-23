import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import { Match, Rule } from 'aws-cdk-lib/aws-events';
import { SqsQueue } from 'aws-cdk-lib/aws-events-targets';
import { Queue, QueueEncryption } from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';

export interface AnalysisEventsProps {
  /**
   * Prefix of this stage's analysis job names. Events are account-wide, so
   * it is what keeps one stage's events out of another's queue.
   */
  readonly jobPrefix: string;
}

/**
 * Where managed analysis services report that a job has ended (add-captions
 * D2): an EventBridge rule for this stage's Transcribe jobs, and the queue
 * the worker reads. Events that keep failing move to a dead-letter queue.
 */
export class AnalysisEvents extends Construct {
  readonly queue: Queue;
  readonly deadLetterQueue: Queue;
  readonly transcribeRule: Rule;

  constructor(scope: Construct, id: string, props: AnalysisEventsProps) {
    super(scope, id);

    this.deadLetterQueue = new Queue(this, 'Dlq', {
      encryption: QueueEncryption.SQS_MANAGED,
      retentionPeriod: Duration.days(14),
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.queue = new Queue(this, 'Queue', {
      encryption: QueueEncryption.SQS_MANAGED,
      visibilityTimeout: Duration.seconds(30),
      // The workflow also checks the job itself, so an event that keeps
      // failing is not worth many tries.
      deadLetterQueue: { queue: this.deadLetterQueue, maxReceiveCount: 5 },
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.transcribeRule = new Rule(this, 'TranscribeEnded', {
      description: 'Transcribe jobs of this stage that completed or failed',
      eventPattern: {
        source: ['aws.transcribe'],
        detailType: ['Transcribe Job State Change'],
        detail: {
          TranscriptionJobName: Match.prefix(`${props.jobPrefix}-`),
          TranscriptionJobStatus: ['COMPLETED', 'FAILED'],
        },
      },
      // CDK adds the queue policy that lets only this rule send.
      targets: [new SqsQueue(this.queue)],
    });
  }
}
