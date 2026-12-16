import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { App } from 'aws-cdk-lib';
import { Platform } from 'aws-cdk-lib/aws-ecr-assets';
import { ContainerImage } from 'aws-cdk-lib/aws-ecs';

import {
  STAGES,
  stackNameFor,
  stagesToSynthesize,
  type StageName,
} from '../lib/config/stages.js';
import {
  type DeployedAppSources,
  MediaIngestionStack,
} from '../lib/stacks/media-ingestion-stack.js';

// Compiled to infra/dist/bin/, so the repository is three levels up.
const REPO_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
);

const app = new App();

// Every stage deploys to the account and region of the developer's AWS
// profile (the CDK CLI sets these from the signed-in identity).
const env = {
  account: process.env['CDK_DEFAULT_ACCOUNT'],
  region: process.env['CDK_DEFAULT_REGION'],
};

/**
 * The built web app and the API and worker images (containerize-apps),
 * built from the repository root for x86_64 Fargate (add-staging-stage D5).
 */
function deployedAppSources(stage: StageName): DeployedAppSources {
  const webBuildDir = join(REPO_DIR, 'apps', 'web', 'dist', 'client');
  if (!existsSync(join(webBuildDir, 'index.html'))) {
    throw new Error(
      `No web build in ${webBuildDir}. Deploy with \`pnpm infra:deploy ${stage}\`, which builds it first.`,
    );
  }
  const image = (app: 'api' | 'worker') =>
    ContainerImage.fromAsset(REPO_DIR, {
      file: `apps/${app}/Dockerfile`,
      platform: Platform.LINUX_AMD64,
    });
  return {
    webBuildDir,
    images: { api: image('api'), worker: image('worker') },
  };
}

// Only the stage named by `-c stage=<name>`, or the local stages when none
// is named (add-staging-stage D1).
for (const stage of stagesToSynthesize(app.node.tryGetContext('stage'))) {
  const deployed = STAGES[stage].deployed;
  new MediaIngestionStack(app, stackNameFor(stage), {
    env,
    stage,
    ...(deployed && { deployedApp: deployedAppSources(stage) }),
    description: deployed
      ? `Media processing apps, database, storage and public entry point (${stage} stage)`
      : `Media ingestion storage and upload events (${stage} stage)`,
  });
}

app.synth();
