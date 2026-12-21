import {
  garbageCollectArgs,
  leftoverLogGroupPrefixes,
  leftoverLogGroupsOf,
} from '../../scripts/stage-cleanup.js';

const GROUPS = [
  '/aws/lambda/MediaIngestion-dev-CustomS3AutoDeleteObjectsCustomResour-abc',
  '/aws/lambda/MediaIngestion-dev-BucketNotificationsHandler050a0587b-def',
  '/aws/lambda/MediaIngestion-e2e-CustomS3AutoDeleteObjectsCustomResour-ghi',
  '/aws/lambda/MediaIngestion-staging-CustomCDKBucketDeployment8693BB6-jkl',
  '/aws/lambda/MediaIngestion-devx-Something-mno',
  '/aws/lambda/BasicApp-dev-Handler-pqr',
  '/ecs/MediaIngestion-dev',
  'MediaIngestion-staging-WebDeployLogs767EBE05-7mTuCkk4ynPo',
  'MediaIngestion-stagingx-WebDeployLogs-abc',
];

describe('leftoverLogGroupsOf (add-staging-stage D10)', () => {
  it("selects only the stage's own leftover log groups", () => {
    expect(leftoverLogGroupsOf('dev', GROUPS)).toEqual([
      '/aws/lambda/MediaIngestion-dev-CustomS3AutoDeleteObjectsCustomResour-abc',
      '/aws/lambda/MediaIngestion-dev-BucketNotificationsHandler050a0587b-def',
    ]);
    expect(leftoverLogGroupsOf('e2e', GROUPS)).toEqual([
      '/aws/lambda/MediaIngestion-e2e-CustomS3AutoDeleteObjectsCustomResour-ghi',
    ]);
    expect(leftoverLogGroupsOf('staging', GROUPS)).toEqual([
      '/aws/lambda/MediaIngestion-staging-CustomCDKBucketDeployment8693BB6-jkl',
      'MediaIngestion-staging-WebDeployLogs767EBE05-7mTuCkk4ynPo',
    ]);
  });

  it('never matches a stack whose name only starts like the stage', () => {
    expect(leftoverLogGroupPrefixes('dev')).toEqual([
      '/aws/lambda/MediaIngestion-dev-',
      'MediaIngestion-dev-',
    ]);
    expect(leftoverLogGroupsOf('dev', GROUPS)).not.toContain(
      '/aws/lambda/MediaIngestion-devx-Something-mno',
    );
    expect(leftoverLogGroupsOf('staging', GROUPS)).not.toContain(
      'MediaIngestion-stagingx-WebDeployLogs-abc',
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
