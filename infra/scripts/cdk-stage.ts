/**
 * `pnpm infra:deploy <stage>` and `pnpm infra:destroy <stage>`: run cdk for
 * one stage's stack and keep infra/cdk-outputs.json in step (design.md D2, D8).
 * Extra arguments go to cdk, e.g. `--require-approval never` or `--force`.
 *
 * add-staging-stage D10:
 * - cdk synthesizes only the named stage (`-c stage=<name>`).
 * - Deploying a deployed stage (`staging`) first checks Docker and the
 *   Temporal API key secret, builds the web app for `/api`, and prints the
 *   stage's address.
 * - Every destroy then deletes the stage's helper Lambda log groups and the
 *   deploy assets no stack uses any more.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  isStageName,
  STAGE_NAMES,
  STAGES,
  stackNameFor,
  type StageName,
} from '../lib/config/stages.js';
import {
  mergeOutputs,
  readOutputsFile,
  removeStack,
  writeOutputsFile,
} from './outputs-file.js';
import { INFRA_DIR, OUTPUTS_FILE, REPO_DIR } from './paths.js';
import {
  currentEnvironment,
  deleteHelperLogGroups,
  garbageCollectArgs,
  secretExists,
} from './stage-cleanup.js';
import { syncEnv } from './sync-env.js';

const CDK_CLI = join(INFRA_DIR, 'node_modules', 'aws-cdk', 'bin', 'cdk');
const WEB_BUILD_INDEX = join(
  REPO_DIR,
  'apps',
  'web',
  'dist',
  'client',
  'index.html',
);

/** Runs cdk; exits with its status if it fails. */
function cdk(args: string[]): void {
  const status = cdkStatus(args);
  if (status !== 0) process.exit(status);
}

function cdkStatus(args: string[]): number {
  const result = spawnSync(process.execPath, [CDK_CLI, ...args], {
    cwd: INFRA_DIR,
    stdio: 'inherit',
  });
  return result.status ?? 1;
}

/** A fixed command with no user input, run through the shell for pnpm.cmd. */
function run(command: string, env: NodeJS.ProcessEnv = {}): number {
  const result = spawnSync(command, {
    cwd: REPO_DIR,
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, ...env },
  });
  return result.status ?? 1;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/**
 * The web app for a deployed stage calls the API at `/api` on its own
 * origin (add-staging-stage D9), so the build doesn't need the address.
 */
function buildWebForDeployedStage(): void {
  console.log('Building the web app with VITE_API_URL=/api ...');
  if (run('pnpm --filter @repo/web build', { VITE_API_URL: '/api' }) !== 0) {
    fail('The web app build failed.');
  }
}

async function checkDeployedStagePrerequisites(
  stage: StageName,
): Promise<void> {
  if (run('docker info --format "{{.ServerVersion}}"') !== 0) {
    fail('Docker is not running: it builds the API and worker images.');
  }
  const config = STAGES[stage];
  if (!config.deployed) return;
  const secretName = config.temporal.apiKeySecretName;
  let exists: boolean;
  try {
    exists = await secretExists(secretName);
  } catch (error) {
    fail(
      `Could not check the secret ${secretName} (signed in to AWS?): ${(error as Error).message}`,
    );
  }
  if (!exists) {
    fail(
      `The Temporal API key secret ${secretName} does not exist. Create it in Secrets Manager with the key in the JSON field "${config.temporal.apiKeySecretField}".`,
    );
  }
}

async function deploy(stage: StageName, cdkArgs: string[]): Promise<void> {
  const stackName = stackNameFor(stage);
  const deployed = STAGES[stage].deployed;
  if (deployed) {
    await checkDeployedStagePrerequisites(stage);
    buildWebForDeployedStage();
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'cdk-outputs-'));
  const runOutputs = join(tempDir, 'outputs.json');
  try {
    cdk([
      'deploy',
      stackName,
      '-c',
      `stage=${stage}`,
      '--outputs-file',
      runOutputs,
      ...(deployed ? ['--require-approval', 'never'] : []),
      ...cdkArgs,
    ]);
    writeOutputsFile(
      OUTPUTS_FILE,
      mergeOutputs(readOutputsFile(OUTPUTS_FILE), readOutputsFile(runOutputs)),
    );
    console.log(`Outputs for ${stackName} written to ${OUTPUTS_FILE}`);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
  // The local apps run against dev. The e2e suite reads the outputs file
  // itself, and a deployed stage runs its own apps, so neither repoints the
  // apps' .env files.
  if (stage === 'dev') syncEnv(stage);
  else console.log(`Not syncing app .env files for the ${stage} stage.`);

  const url = readOutputsFile(OUTPUTS_FILE)[stackName]?.['StagingUrl'];
  if (url) {
    console.log(`\nThe ${stage} stage is at ${url}`);
    console.log(
      `Remove it when you're done: pnpm infra:destroy ${stage} --force`,
    );
  }
}

async function destroy(stage: StageName, cdkArgs: string[]): Promise<void> {
  const stackName = stackNameFor(stage);
  // cdk destroy synthesizes the stack, and a deployed stage bundles the web
  // build, so it must exist (its contents don't matter for a destroy).
  if (STAGES[stage].deployed && !existsSync(WEB_BUILD_INDEX)) {
    buildWebForDeployedStage();
  }
  cdk(['destroy', stackName, '-c', `stage=${stage}`, ...cdkArgs]);
  writeOutputsFile(
    OUTPUTS_FILE,
    removeStack(readOutputsFile(OUTPUTS_FILE), stackName),
  );

  // Cleanup never fails the destroy: the stack is already gone.
  try {
    const deleted = await deleteHelperLogGroups(stage);
    console.log(
      deleted.length === 0
        ? 'No helper Lambda log groups to delete.'
        : `Deleted ${deleted.length} helper Lambda log group(s):\n  ${deleted.join('\n  ')}`,
    );
  } catch (error) {
    console.warn(
      `Warning: could not delete the helper Lambda log groups: ${(error as Error).message}`,
    );
  }
  try {
    const environment = await currentEnvironment();
    console.log(`Deleting deploy assets no stack uses in ${environment} ...`);
    if (cdkStatus(garbageCollectArgs(environment)) !== 0) {
      console.warn(
        'Warning: cdk gc failed. Unused files may remain in the CDK bootstrap bucket and images in its ECR repository.',
      );
    }
  } catch (error) {
    console.warn(
      `Warning: could not delete unused deploy assets: ${(error as Error).message}`,
    );
  }
}

const [command, stage, ...cdkArgs] = process.argv.slice(2);
if ((command !== 'deploy' && command !== 'destroy') || !stage) {
  console.error(
    `Usage: pnpm infra:<deploy|destroy> <${STAGE_NAMES.join('|')}> [cdk args]`,
  );
  process.exit(2);
}
if (!isStageName(stage)) {
  console.error(`Unknown stage "${stage}". Stages: ${STAGE_NAMES.join(', ')}`);
  process.exit(2);
}

if (command === 'deploy') await deploy(stage, cdkArgs);
else await destroy(stage, cdkArgs);
