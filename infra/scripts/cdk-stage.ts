/**
 * `pnpm infra:deploy <stage>` and `pnpm infra:destroy <stage>`: run cdk for
 * one stage's stack and keep infra/cdk-outputs.json in step (design.md D2, D8).
 * Extra arguments go to cdk, e.g. `--require-approval never` or `--force`.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isStageName,
  STAGE_NAMES,
  stackNameFor,
} from '../lib/config/stages.js';
import {
  mergeOutputs,
  readOutputsFile,
  removeStack,
  writeOutputsFile,
} from './outputs-file.js';

// Compiled to infra/dist/scripts/, so the workspace is two levels up.
const INFRA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const OUTPUTS_FILE = join(INFRA_DIR, 'cdk-outputs.json');
const CDK_CLI = join(INFRA_DIR, 'node_modules', 'aws-cdk', 'bin', 'cdk');

function cdk(args: string[]): void {
  const result = spawnSync(process.execPath, [CDK_CLI, ...args], {
    cwd: INFRA_DIR,
    stdio: 'inherit',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function deploy(stackName: string, cdkArgs: string[]): void {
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

const stackName = stackNameFor(stage);
if (command === 'deploy') deploy(stackName, cdkArgs);
else destroy(stackName, cdkArgs);
