import {
  garbageCollectArgs,
  helperLogGroupPrefix,
  helperLogGroupsOf,
} from '../../scripts/stage-cleanup.js';

const GROUPS = [
  '/aws/lambda/MediaIngestion-dev-CustomS3AutoDeleteObjectsCustomResour-abc',
  '/aws/lambda/MediaIngestion-dev-BucketNotificationsHandler050a0587b-def',
  '/aws/lambda/MediaIngestion-e2e-CustomS3AutoDeleteObjectsCustomResour-ghi',
  '/aws/lambda/MediaIngestion-staging-CustomCDKBucketDeployment8693BB6-jkl',
  '/aws/lambda/MediaIngestion-devx-Something-mno',
  '/aws/lambda/BasicApp-dev-Handler-pqr',
  '/ecs/MediaIngestion-dev',
];

describe('helperLogGroupsOf (add-staging-stage D10)', () => {
  it("selects only the stage's own helper Lambda log groups", () => {
    expect(helperLogGroupsOf('dev', GROUPS)).toEqual([
      '/aws/lambda/MediaIngestion-dev-CustomS3AutoDeleteObjectsCustomResour-abc',
      '/aws/lambda/MediaIngestion-dev-BucketNotificationsHandler050a0587b-def',
    ]);
    expect(helperLogGroupsOf('e2e', GROUPS)).toEqual([
      '/aws/lambda/MediaIngestion-e2e-CustomS3AutoDeleteObjectsCustomResour-ghi',
    ]);
    expect(helperLogGroupsOf('staging', GROUPS)).toEqual([
      '/aws/lambda/MediaIngestion-staging-CustomCDKBucketDeployment8693BB6-jkl',
    ]);
  });

  it('never matches a stack whose name only starts like the stage', () => {
    expect(helperLogGroupPrefix('dev')).toBe('/aws/lambda/MediaIngestion-dev-');
    expect(helperLogGroupsOf('dev', GROUPS)).not.toContain(
      '/aws/lambda/MediaIngestion-devx-Something-mno',
    );
  });
});

describe('garbageCollectArgs', () => {
  it('collects every unreferenced asset now, without a prompt', () => {
    expect(garbageCollectArgs('aws://123456789012/us-east-1')).toEqual([
      'gc',
      'aws://123456789012/us-east-1',
      '--unstable=gc',
      '--action=full',
      '--type=all',
      '--rollback-buffer-days=0',
      '--created-buffer-days=0',
      '--confirm=false',
    ]);
  });
});
