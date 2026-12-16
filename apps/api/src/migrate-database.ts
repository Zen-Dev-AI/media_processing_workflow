import { runMigrations } from '@repo/db';
import { z } from 'zod';

/**
 * The one-off migration command's logic; `migrate.ts` is its entry point,
 * run as `node dist/migrate.js` (containerize-apps D6).
 *
 * Applies pending Drizzle migrations to `DATABASE_URL` and exits: 0 on
 * success, 1 on failure. Locally the compose `migrate` service runs it before
 * the API starts; a deployed stage runs it once per deploy, before the
 * services update. The API never migrates on startup, so several API
 * instances can't race to migrate. Drizzle's migrator takes no lock, so two
 * runs must not overlap.
 */

const MigrateEnvSchema = z.object({
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//, 'Must be a postgres:// connection URL'),
});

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
  const parsed = MigrateEnvSchema.safeParse(env);
  if (!parsed.success) {
    logError(
      `[migrate] Invalid configuration: ${parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ')}`,
    );
    return 1;
  }

  const started = now();
  try {
    await apply(parsed.data.DATABASE_URL);
  } catch (error) {
    logError('[migrate] Migration failed:', error);
    return 1;
  }
  log(`[migrate] Database is up to date (${Math.round(now() - started)} ms)`);
  return 0;
}
