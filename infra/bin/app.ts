import { App } from 'aws-cdk-lib';

import { MediaIngestionStack } from '../lib/stacks/media-ingestion-stack.js';
import { STAGE_NAMES, STAGES, stackNameFor } from '../lib/config/stages.js';

const app = new App();

// Every stage deploys to the account and region of the developer's AWS
// profile (the CDK CLI sets these from the signed-in identity).
const env = {
  account: process.env['CDK_DEFAULT_ACCOUNT'],
  region: process.env['CDK_DEFAULT_REGION'],
};

for (const stage of STAGE_NAMES) {
  new MediaIngestionStack(app, stackNameFor(stage), {
    env,
    stage,
    webOrigin: STAGES[stage].webOrigin,
    description: `Media ingestion storage and upload events (${stage} stage)`,
  });
}

app.synth();
