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
 * The log group prefixes `cdk destroy` can leave behind for a stage:
 * - `/aws/lambda/<stack>-`: the helper Lambdas' own groups (bucket emptying,
 *   bucket notifications). Lambda creates them on first run, so
 *   CloudFormation never owns them (add-aws-dev-environment D5).
 * - `<stack>-`: groups the stack does own, such as the web deploy's
 *   `WebDeployLogs`. CloudFormation deletes it, but the deploy Lambda still
 *   runs for the delete and Lambda creates the group again, so every destroy
 *   left one behind (add-staging-stage, found applying 7.5).
 *
 * The trailing dash keeps `dev` from matching a stack such as
 * `MediaIngestion-devx`. Cleanup runs only after the stack is gone, so
 * nothing under these prefixes is still in use.
 */
export function leftoverLogGroupPrefixes(stage: StageName): string[] {
  const stack = stackNameFor(stage);
  return [`/aws/lambda/${stack}-`, `${stack}-`];
}

/** The log groups among `names` that a destroyed stage left behind. */
export function leftoverLogGroupsOf(
  stage: StageName,
  names: readonly string[],
): string[] {
  const prefixes = leftoverLogGroupPrefixes(stage);
  return names.filter((name) =>
    prefixes.some((prefix) => name.startsWith(prefix)),
  );
}

/** Deletes the log groups a destroyed stage left behind; returns their names. */
export async function deleteLeftoverLogGroups(
  stage: StageName,
  logs = new CloudWatchLogsClient({}),
): Promise<string[]> {
  const names: string[] = [];
  for (const logGroupNamePrefix of leftoverLogGroupPrefixes(stage)) {
    for await (const page of paginateDescribeLogGroups(
      { client: logs },
      { logGroupNamePrefix },
    )) {
      for (const group of page.logGroups ?? []) {
        if (group.logGroupName) names.push(group.logGroupName);
      }
    }
  }
  const toDelete = leftoverLogGroupsOf(stage, names);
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
