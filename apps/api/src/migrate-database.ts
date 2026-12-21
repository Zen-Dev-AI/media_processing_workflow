import {
  DatabaseConfigError,
  resolveDatabaseUrl,
  runMigrations,
} from '@repo/db';

/**
 * The one-off migration command's logic; `migrate.ts` is its entry point,
 * run as `node dist/migrate.js` (containerize-apps D6).
 *
 * Applies pending Drizzle migrations to `DATABASE_URL` (or, in a deployed
 * stage, the separate `DATABASE_*` fields: add-staging-stage D4) and exits: 0 on
 * success, 1 on failure. Locally the compose `migrate` service runs it before
 * the API starts; in the staging stage it runs as the API task's first
 * container, and the API container starts only if it succeeds
 * (add-staging-stage D7). The API process itself never migrates. Drizzle's migrator takes no lock, so two
 * runs must not overlap.
 */

/** A connection URL Drizzle's migrator can use, or the configuration error. */
function readConnectionString(
  env: Record<string, string | undefined>,
): { url: string } | { error: string } {
  let url: string | undefined;
  try {
    url = resolveDatabaseUrl(env);
  } catch (error) {
    if (error instanceof DatabaseConfigError) {
      return { error: `${error.key}: ${error.message}` };
    }
    throw error;
  }
  if (url === undefined) {
    return { error: 'DATABASE_URL: Set DATABASE_URL or the DATABASE_* fields' };
  }
  if (!/^postgres(ql)?:\/\//.test(url)) {
    return { error: 'DATABASE_URL: Must be a postgres:// connection URL' };
  }
  return { url };
}

export interface MigrateDeps {
  /** Applies the migrations; `runMigrations` from `@repo/db` by default. */
  readonly apply?: (connectionString: string) => Promise<void>;
  readonly log?: (message: string) => void;
  readonly logError?: (message: string, error?: unknown) => void;
  readonly now?: () => number;
}

/** Runs the migrations and returns the process exit code. */
export async function migrateDatabase(
  env: Record<string, string | undefined>,
  {
    apply = runMigrations,
    log = (message) => console.log(message),
    logError = (message, error) => console.error(message, error ?? ''),
    now = () => performance.now(),
  }: MigrateDeps = {},
): Promise<0 | 1> {
  const config = readConnectionString(env);
  if ('error' in config) {
    logError(`[migrate] Invalid configuration: ${config.error}`);
    return 1;
  }

  const started = now();
  try {
    await apply(config.url);
  } catch (error) {
    logError('[migrate] Migration failed:', error);
    return 1;
  }
  log(`[migrate] Database is up to date (${Math.round(now() - started)} ms)`);
  return 0;
}
