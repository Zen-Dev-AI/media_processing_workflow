// Test-only: an in-memory Postgres (PGlite, Postgres compiled to WebAssembly)
// with the real Drizzle migrations applied, so tests exercise real SQL without
// Docker. Excluded from the build (tsconfig.build.json).
import { PGlite } from '@electric-sql/pglite';
import { type Database, migrationsFolder, sql } from '@repo/db';
import * as schema from '@repo/db/schema';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

export interface TestDb {
  /** Typed as the app's `Database`; the query builder API is identical. */
  db: Database;
  /** Empties the tables between tests. */
  reset: () => Promise<void>;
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
        sql`TRUNCATE TABLE jobs, todos RESTART IDENTITY CASCADE`,
      );
    },
    close: () => client.close(),
  };
}
