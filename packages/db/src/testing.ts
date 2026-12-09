// Test-only (`@repo/db/testing`): an in-memory Postgres (PGlite, Postgres
// compiled to WebAssembly) with the real Drizzle migrations applied, so unit
// tests exercise real SQL without Docker. Never import this from app code.
// `@electric-sql/pglite` is an optional peer: list it as a devDependency of the
// app whose tests use this helper. See add-jobs-walking-skeleton design D13.
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { Database } from './client.js';
import { migrationsFolder } from './migrate.js';
import * as schema from './schema.js';

export interface TestDb {
  /** Typed as the app's `Database`; the query builder API is identical. */
  db: Database;
  /** Empties the tables between tests. */
  reset: () => Promise<void>;
  /**
   * Listens for Postgres notifications on `channel` (e.g. 'job_changed');
   * resolves to a function that stops listening.
   */
  listen: (
    channel: string,
    onNotify: (payload: string) => void,
  ) => Promise<() => Promise<void>>;
  close: () => Promise<void>;
}

/** Create once per test file (beforeAll); it takes a moment to start. */
export async function createTestDb(): Promise<TestDb> {
  const client = new PGlite();
  const pgliteDb = drizzle(client, { schema });
  await migrate(pgliteDb, { migrationsFolder });

  const db = pgliteDb as unknown as Database;
  return {
    db,
    reset: async () => {
      await db.execute(
        sql`TRUNCATE TABLE job_steps, jobs, refresh_tokens, users RESTART IDENTITY CASCADE`,
      );
    },
    listen: (channel, onNotify) => client.listen(channel, onNotify),
    close: () => client.close(),
  };
}
