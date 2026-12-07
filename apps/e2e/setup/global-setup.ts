import { createDb, runMigrations, sql } from '@repo/db';
import { TEST_DATABASE_NAME, TEST_DATABASE_URL } from './env.js';

/** Creates the test database if it doesn't exist, then applies migrations. */
export default async function globalSetup(): Promise<void> {
  const adminUrl = new URL(TEST_DATABASE_URL);
  adminUrl.pathname = '/postgres';

  const admin = createDb(adminUrl.toString());
  try {
    const existing = await admin.db.execute(
      sql`select 1 from pg_database where datname = ${TEST_DATABASE_NAME}`,
    );
    if (existing.length === 0) {
      await admin.db.execute(
        sql`create database ${sql.identifier(TEST_DATABASE_NAME)}`,
      );
    }
  } finally {
    await admin.close();
  }

  await runMigrations(TEST_DATABASE_URL);
}
