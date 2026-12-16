// Entry point of the one-off migration command: `node dist/migrate.js`.
// See migrate-database.ts and containerize-apps design D6.
import { migrateDatabase } from './migrate-database.js';

process.exitCode = await migrateDatabase(process.env);
