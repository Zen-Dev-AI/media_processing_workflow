import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Level, LevelWithSilent } from 'pino';

/**
 * What the request log keeps of each request and response. pino-http's
 * defaults log every header both ways (about 2 KB a line, most of it helmet's
 * fixed response headers); these keep what a request is searched and read by.
 * Dropping headers also keeps tokens and cookies out of the log, with the
 * `redact` paths left as a backstop.
 */
export interface LoggedRequest {
  id: unknown;
  method: string | undefined;
  url: string | undefined;
  remoteAddress: string | undefined;
}

export interface LoggedResponse {
  statusCode: number | undefined;
}

/** Receives pino's standard request serialization (pino-http wraps it). */
export function serializeRequest(req: {
  id?: unknown;
  method?: string;
  url?: string;
  remoteAddress?: string;
}): LoggedRequest {
  return {
    id: req.id,
    method: req.method,
    url: req.url,
    remoteAddress: req.remoteAddress,
  };
}

export function serializeResponse(res: {
  statusCode?: number;
}): LoggedResponse {
  return { statusCode: res.statusCode };
}

/** `/health` and `/health/ready`, under any route prefix, with any query. */
const HEALTH_PATH = /\/health(?:\/ready)?$/;

export function isHealthCheck(url: string | undefined): boolean {
  const path = (url ?? '').split('?', 1)[0] ?? '';
  return HEALTH_PATH.test(path);
}

/**
 * The level of a finished request's log line:
 * - a successful health check isn't logged: the load balancer calls it every
 *   few seconds from each node, which would bury every other request. A
 *   failing one is logged like any other failure;
 * - 5xx (or an error thrown) is `error`, 4xx is `warn`, the rest `info`, so
 *   `level >= 40` finds every request that went wrong.
 */
export function requestLogLevel(
  req: IncomingMessage,
  res: ServerResponse,
  error?: Error,
): LevelWithSilent {
  const level = statusLevel(res.statusCode, error);
  if (level === 'info' && isHealthCheck(req.url)) {
    return 'silent';
  }
  return level;
}

function statusLevel(statusCode: number, error?: Error): Level {
  if (error !== undefined || statusCode >= 500) {
    return 'error';
  }
  if (statusCode >= 400) {
    return 'warn';
  }
  return 'info';
}
