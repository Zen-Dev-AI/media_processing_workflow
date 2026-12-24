import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';

export interface HttpSecurityOptions {
  /** The web app's origin (CORS_ORIGIN). */
  webOrigin: string;
  /** Proxies in front of the API (TRUSTED_PROXY_HOPS). */
  trustedProxyHops: number;
}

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
 *   no `Origin` or `Sec-Fetch-Site` (curl, scripts) pass;
 * - the visitor's IP (`req.ip`) for the rate limits. Each proxy appends the
 *   address it was called from to `X-Forwarded-For`, so counting a fixed
 *   number of proxies back from the connection finds the visitor. Whatever
 *   the client put in the header is further left, and unused
 *   (ride-out-outages-and-fix-rate-limit-ips D7).
 */
export function applyHttpSecurity(
  app: INestApplication,
  { webOrigin, trustedProxyHops }: HttpSecurityOptions,
): void {
  (app as NestExpressApplication).set('trust proxy', trustedProxyHops);
  app.enableCsrfProtection({ trustedOrigins: [webOrigin] });
  app.use(helmet());
  app.enableCors({ origin: webOrigin, credentials: true });
}
