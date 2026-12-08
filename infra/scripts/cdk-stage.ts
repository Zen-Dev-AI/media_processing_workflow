/**
 * `pnpm infra:deploy <stage>` and `pnpm infra:destroy <stage>`: run cdk for
 * one stage's stack and keep infra/cdk-outputs.json in step (design.md D2, D8).
 * Extra arguments go to cdk, e.g. `--require-approval never` or `--force`.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  isStageName,
  STAGE_NAMES,
  stackNameFor,
  type StageName,
} from '../lib/config/stages.js';
import {
  mergeOutputs,
  readOutputsFile,
  removeStack,
  writeOutputsFile,
} from './outputs-file.js';
import { INFRA_DIR, OUTPUTS_FILE } from './paths.js';
import { syncEnv } from './sync-env.js';

const CDK_CLI = join(INFRA_DIR, 'node_modules', 'aws-cdk', 'bin', 'cdk');

function cdk(args: string[]): void {
  const result = spawnSync(process.execPath, [CDK_CLI, ...args], {
    cwd: INFRA_DIR,
    stdio: 'inherit',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function deploy(stage: StageName, cdkArgs: string[]): void {
  const stackName = stackNameFor(stage);
  const tempDir = mkdtempSync(join(tmpdir(), 'cdk-outputs-'));
  const runOutputs = join(tempDir, 'outputs.json');
  try {
    cdk(['deploy', stackName, '--outputs-file', runOutputs, ...cdkArgs]);
    writeOutputsFile(
      OUTPUTS_FILE,
      mergeOutputs(readOutputsFile(OUTPUTS_FILE), readOutputsFile(runOutputs)),
    );
    console.log(`Outputs for ${stackName} written to ${OUTPUTS_FILE}`);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
  // The local apps run against dev. The e2e suite reads the outputs file
  // itself, so deploying e2e must not repoint the apps' .env files.
  if (stage === 'dev') syncEnv(stage);
  else console.log(`Not syncing app .env files for the ${stage} stage.`);
}

function destroy(stackName: string, cdkArgs: string[]): void {
  cdk(['destroy', stackName, ...cdkArgs]);
  writeOutputsFile(
    OUTPUTS_FILE,
    removeStack(readOutputsFile(OUTPUTS_FILE), stackName),
  );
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

if (command === 'deploy') deploy(stage, cdkArgs);
else destroy(stackNameFor(stage), cdkArgs);
