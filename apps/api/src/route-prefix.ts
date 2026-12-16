import type { INestApplication } from '@nestjs/common';

/**
 * Serves every route under `basePath` (e.g. `/api/jobs`), so one public
 * address can serve the web app at `/` and the API at `/api`
 * (add-staging-stage D8). Shared by main.ts and the HTTP tests. An empty
 * `basePath` keeps routes at the root, as in local development.
 */
export function applyRoutePrefix(
  app: INestApplication,
  basePath: string,
): void {
  if (basePath !== '') {
    app.setGlobalPrefix(basePath);
  }
}
