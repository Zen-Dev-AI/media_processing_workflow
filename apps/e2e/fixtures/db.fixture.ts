import { test as base } from '@playwright/test';
import { createDb, type Database, sql } from '@repo/db';
import { TEST_DATABASE_URL } from '../setup/env.js';

export interface DbFixtures {
  db: Database;
  resetDb: () => Promise<void>;
}

export const test = base.extend<DbFixtures>({
  // oxlint-disable-next-line no-empty-pattern
  db: async ({}, use) => {
    const connection = createDb(TEST_DATABASE_URL);
    try {
      await use(connection.db);
    } finally {
      await connection.close();
    }
  },
  resetDb: async ({ db }, use) => {
    const reset = async () => {
      await db.execute(
        sql`TRUNCATE TABLE job_steps, jobs, refresh_tokens, users RESTART IDENTITY CASCADE`,
      );
    };
    await use(reset);
  },
});

export { expect } from '@playwright/test';
