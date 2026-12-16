/**
 * What `pnpm infra:deploy` checks first and what `pnpm infra:destroy` cleans
 * up after `cdk destroy` (add-staging-stage D10).
 */
import {
  CloudWatchLogsClient,
  DeleteLogGroupCommand,
  paginateDescribeLogGroups,
} from '@aws-sdk/client-cloudwatch-logs';
import {
  DescribeSecretCommand,
  ResourceNotFoundException,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';

import { stackNameFor, type StageName } from '../lib/config/stages.js';

/**
 * The log group prefix of a stage's helper Lambdas (bucket emptying, bucket
 * notifications). Lambda creates these groups itself on first run, so
 * CloudFormation never owns them and `cdk destroy` leaves them behind
 * (add-aws-dev-environment D5). The trailing dash keeps `dev` from matching
 * a stack such as `MediaIngestion-devx`.
 */
export function helperLogGroupPrefix(stage: StageName): string {
  return `/aws/lambda/${stackNameFor(stage)}-`;
}

/** The log groups among `names` that belong to the stage's helper Lambdas. */
export function helperLogGroupsOf(
  stage: StageName,
  names: readonly string[],
): string[] {
  const prefix = helperLogGroupPrefix(stage);
  return names.filter((name) => name.startsWith(prefix));
}

/** Deletes the stage's helper Lambda log groups; returns their names. */
export async function deleteHelperLogGroups(
  stage: StageName,
  logs = new CloudWatchLogsClient({}),
): Promise<string[]> {
  const names: string[] = [];
  for await (const page of paginateDescribeLogGroups(
    { client: logs },
    { logGroupNamePrefix: helperLogGroupPrefix(stage) },
  )) {
    for (const group of page.logGroups ?? []) {
      if (group.logGroupName) names.push(group.logGroupName);
    }
  }
  const toDelete = helperLogGroupsOf(stage, names);
  for (const logGroupName of toDelete) {
    await logs.send(new DeleteLogGroupCommand({ logGroupName }));
  }
  return toDelete;
}

/**
 * Whether a secret exists, from its metadata only: DescribeSecret never
 * returns the value.
 */
export async function secretExists(
  secretId: string,
  secrets = new SecretsManagerClient({}),
): Promise<boolean> {
  try {
    await secrets.send(new DescribeSecretCommand({ SecretId: secretId }));
    return true;
  } catch (error) {
    if (error instanceof ResourceNotFoundException) return false;
    throw error;
  }
}

/** `aws://<account>/<region>` of the signed-in identity, for `cdk gc`. */
export async function currentEnvironment(
  sts = new STSClient({}),
): Promise<string> {
  const { Account } = await sts.send(new GetCallerIdentityCommand({}));
  const region = await sts.config.region();
  return `aws://${Account}/${region}`;
}

/**
 * `cdk gc` arguments that delete, without asking, every bootstrap asset (S3
 * files and ECR images) that no stack in the environment references any
 * more. Both buffers are 0: the images a stage just pushed are less than a
 * day old. Checked against CLI 2.1149 (add-staging-stage task 1.3).
 */
export function garbageCollectArgs(environment: string): string[] {
  return [
    'gc',
    environment,
    '--unstable=gc',
    '--action=full',
    '--type=all',
    '--rollback-buffer-days=0',
    '--created-buffer-days=0',
    '--confirm=false',
  ];
}
