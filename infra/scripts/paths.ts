import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Scripts compile to infra/dist/scripts/, so the workspace is two levels up.
export const INFRA_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
export const REPO_DIR = join(INFRA_DIR, '..');
export const OUTPUTS_FILE = join(INFRA_DIR, 'cdk-outputs.json');
