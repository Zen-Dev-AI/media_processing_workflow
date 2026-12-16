/**
 * `pnpm infra:env <stage>`: write a deployed stage's bucket names, queue URL
 * and role ARNs into apps/api/.env and apps/worker/.env (design.md D8).
 * Only the managed keys change; every other line stays as it is.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import {
  isLocalStageName,
  LOCAL_STAGE_NAMES,
  type StageName,
} from '../lib/config/stages.js';
import { appEnvFor, type AppName } from './app-env.js';
import { updateEnvContent } from './env-file.js';
import { readOutputsFile } from './outputs-file.js';
import { OUTPUTS_FILE, REPO_DIR } from './paths.js';

export function syncEnv(stage: StageName): void {
  const profile = process.env['AWS_PROFILE'] || 'default';
  const env = appEnvFor(readOutputsFile(OUTPUTS_FILE), stage, profile);

  for (const app of Object.keys(env) as AppName[]) {
    const path = join(REPO_DIR, 'apps', app, '.env');
    const shown = relative(REPO_DIR, path);
    if (!existsSync(path)) {
      throw new Error(
        `${shown} not found. Copy apps/${app}/.env.example to it first.`,
      );
    }
    const before = readFileSync(path, 'utf8');
    const after = updateEnvContent(
      before,
      env[app],
      `Managed by pnpm infra:env (AWS stage settings)`,
    );
    writeFileSync(path, after);
    console.log(
      `${shown}: ${stage} stage settings written (${Object.keys(env[app]).join(', ')})`,
    );
  }
}

const isMain = process.argv[1]?.endsWith('sync-env.js');
if (isMain) {
  const stage = process.argv[2];
  if (!stage || !isLocalStageName(stage)) {
    console.error(
      `Usage: pnpm infra:env <${LOCAL_STAGE_NAMES.join('|')}> (local stages only)`,
    );
    process.exit(2);
  }
  try {
    syncEnv(stage);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}
