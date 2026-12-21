/**
 * Where the apps find their database (add-staging-stage D4).
 *
 * Locally the apps get one `DATABASE_URL`. A deployed stage gets separate
 * fields instead, because ECS injects a secret one JSON field at a time and
 * can't compose a URL from the database secret's username and password.
 */

/** The separate fields; all of them or none must be set. */
export const DATABASE_FIELDS = [
  'DATABASE_HOST',
  'DATABASE_PORT',
  'DATABASE_NAME',
  'DATABASE_USER',
  'DATABASE_PASSWORD',
] as const;

/** A database setting that can't be turned into a connection URL. */
export class DatabaseConfigError extends Error {
  override name = 'DatabaseConfigError';

  constructor(
    readonly key: string,
    message: string,
  ) {
    super(message);
  }
}

type Env = Readonly<Record<string, unknown>>;

/** An empty value counts as unset, as elsewhere in the env files. */
function read(env: Env, key: string): string | undefined {
  const value = env[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * The connection URL from `env`, or `undefined` when neither `DATABASE_URL`
 * nor any of the separate fields is set (callers then use their default).
 *
 * - `DATABASE_URL` wins when set.
 * - Otherwise all five `DATABASE_*` fields build the URL, with the user and
 *   password URL-encoded.
 * - `DATABASE_SSL=require` adds `sslmode=require` (postgres-js then connects
 *   over TLS).
 *
 * Throws {@link DatabaseConfigError} for a partial set of fields, a port
 * that isn't a number, or a `DATABASE_SSL` other than `require`.
 */
export function resolveDatabaseUrl(env: Env): string | undefined {
  const ssl = read(env, 'DATABASE_SSL');
  if (ssl !== undefined && ssl !== 'require') {
    throw new DatabaseConfigError('DATABASE_SSL', 'Must be "require" or unset');
  }

  const url = read(env, 'DATABASE_URL') ?? fromFields(env);
  if (url === undefined || ssl === undefined) {
    return url;
  }
  const withSsl = new URL(url);
  withSsl.searchParams.set('sslmode', 'require');
  return withSsl.href;
}

function fromFields(env: Env): string | undefined {
  const values = DATABASE_FIELDS.map((key) => read(env, key));
  if (values.every((value) => value === undefined)) {
    return undefined;
  }
  const missing = DATABASE_FIELDS.filter((_, i) => values[i] === undefined);
  if (missing.length > 0) {
    throw new DatabaseConfigError(
      missing[0]!,
      `Set all of ${DATABASE_FIELDS.join(', ')}, or none (missing ${missing.join(', ')})`,
    );
  }

  const [host, port, name, user, password] = values as string[];
  if (!/^\d+$/.test(port!)) {
    throw new DatabaseConfigError('DATABASE_PORT', 'Must be a port number');
  }
  return `postgresql://${encodeURIComponent(user!)}:${encodeURIComponent(
    password!,
  )}@${host}:${port}/${encodeURIComponent(name!)}`;
}
