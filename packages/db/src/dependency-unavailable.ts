/**
 * Codes for "could not reach it" or "lost the connection": Node's network
 * errors, postgres.js's own, and Postgres shutting down, starting up or out
 * of connections.
 */
const UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'ETIMEDOUT',
  'CONNECT_TIMEOUT',
  'CONNECTION_CLOSED',
  'CONNECTION_DESTROYED',
  'CONNECTION_ENDED',
  '53300',
  '57P01',
  '57P02',
  '57P03',
]);

/**
 * Whether an error comes from a dependency (in practice Postgres) that can't
 * be reached right now, so the same request may work shortly. Drizzle wraps
 * the driver's error, so the causes are checked too. A query that Postgres
 * answered with an error is not one of these.
 */
export function isDependencyUnavailable(error: unknown): boolean {
  let current = error;
  // Bounded, in case an error is its own cause.
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (
      'code' in current &&
      typeof current.code === 'string' &&
      UNAVAILABLE_CODES.has(current.code)
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
}
