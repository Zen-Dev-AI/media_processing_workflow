import type { INestApplication } from '@nestjs/common';
import helmet from 'helmet';

/**
 * Browser-facing protections, shared by main.ts and the HTTP tests so the
 * tests exercise the real setup:
 *
 * - helmet's security headers;
 * - CORS for the web app, with credentials (the refresh cookie);
 * - cross-site request protection (add-authentication D5): a browser
 *   POST/PUT/PATCH/DELETE from any origin but the web app's is refused with
 *   403. The web app (`:3000`) and API (`:3001`) are same-site but not
 *   same-origin, so the web origin must be trusted explicitly. Requests with
 *   no `Origin` or `Sec-Fetch-Site` (curl, scripts) pass.
 */
export function applyHttpSecurity(
  app: INestApplication,
  webOrigin: string,
): void {
  app.enableCsrfProtection({ trustedOrigins: [webOrigin] });
  app.use(helmet());
  app.enableCors({ origin: webOrigin, credentials: true });
}
