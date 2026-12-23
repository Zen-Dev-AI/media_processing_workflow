import {
  appEnvFor,
  MissingStageOutputsError,
  queueArnOfUrl,
  regionOfQueueUrl,
} from '../../scripts/app-env.js';

const QUEUE_URL = 'https://sqs.us-east-1.amazonaws.com/111122223333/q';
const devOutputs = {
  'MediaIngestion-dev': {
    IngestBucketName: 'dev-ingest',
    MediaBucketName: 'dev-media',
    IngestQueueUrl: QUEUE_URL,
    IngestDlqUrl: `${QUEUE_URL}-dlq`,
    AnalysisEventsQueueUrl: `${QUEUE_URL}-analysis`,
    AnalysisJobPrefix: 'MediaIngestion-dev',
    ApiRoleArn: 'arn:aws:iam::111122223333:role/api',
    WorkerRoleArn: 'arn:aws:iam::111122223333:role/worker',
  },
};

describe('appEnvFor', () => {
  it('gives each app only the keys it reads, and its own role', () => {
    expect(appEnvFor(devOutputs, 'dev', 'default')).toEqual({
      api: {
        AWS_REGION: 'us-east-1',
        AWS_PROFILE: 'default',
        AWS_ROLE_ARN: 'arn:aws:iam::111122223333:role/api',
        INGEST_BUCKET: 'dev-ingest',
        INGEST_QUEUE_URL: QUEUE_URL,
        INGEST_DLQ_URL: `${QUEUE_URL}-dlq`,
        MEDIA_BUCKET: 'dev-media',
      },
      worker: {
        AWS_REGION: 'us-east-1',
        AWS_PROFILE: 'default',
        AWS_ROLE_ARN: 'arn:aws:iam::111122223333:role/worker',
        INGEST_BUCKET: 'dev-ingest',
        MEDIA_BUCKET: 'dev-media',
        ANALYSIS_EVENTS_QUEUE_URL: `${QUEUE_URL}-analysis`,
        ANALYSIS_JOB_PREFIX: 'MediaIngestion-dev',
      },
    });
  });

  it('uses the given profile', () => {
    expect(appEnvFor(devOutputs, 'dev', 'sandbox').api['AWS_PROFILE']).toBe(
      'sandbox',
    );
  });

  it('tells the developer to deploy a stage with no outputs', () => {
    expect(() => appEnvFor(devOutputs, 'e2e', 'default')).toThrow(
      new MissingStageOutputsError(
        'e2e',
        'No outputs for MediaIngestion-e2e in infra/cdk-outputs.json.',
      ),
    );
    expect(() => appEnvFor({}, 'dev', 'default')).toThrow(
      /Deploy the stage first: pnpm infra:deploy dev/,
    );
  });

  it('names outputs missing from an older deploy', () => {
    const { ApiRoleArn: _dropped, ...partial } =
      devOutputs['MediaIngestion-dev'];

    expect(() =>
      appEnvFor({ 'MediaIngestion-dev': partial }, 'dev', 'default'),
    ).toThrow('MediaIngestion-dev outputs lack ApiRoleArn.');
  });
});

describe('queueArnOfUrl', () => {
  it('builds the queue ARN from its URL', () => {
    expect(
      queueArnOfUrl(
        'https://sqs.us-east-1.amazonaws.com/111122223333/MediaIngestion-dev-IngestDlq-AbC123',
      ),
    ).toBe(
      'arn:aws:sqs:us-east-1:111122223333:MediaIngestion-dev-IngestDlq-AbC123',
    );
  });

  it('rejects anything else', () => {
    expect(() => queueArnOfUrl('http://localhost:4566/000/q')).toThrow(
      'Not an SQS queue URL',
    );
  });
});

describe('regionOfQueueUrl', () => {
  it('reads the region from an SQS queue URL', () => {
    expect(
      regionOfQueueUrl('https://sqs.eu-west-2.amazonaws.com/111122223333/q'),
    ).toBe('eu-west-2');
  });

  it('rejects anything else', () => {
    expect(() => regionOfQueueUrl('http://localhost:4566/000/q')).toThrow(
      'Not an SQS queue URL',
    );
  });
});
