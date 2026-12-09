import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import * as schema from './schema.js';

export type Database = PostgresJsDatabase<typeof schema>;

export interface DbConnection {
  db: Database;
  client: Sql;
  close: () => Promise<void>;
}

export function createDb(connectionString?: string): DbConnection {
  const url = connectionString ?? process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set');
  }

  const client = postgres(url, {
    max: 10,
  });
  const db = drizzle(client, { schema });

  return {
    db,
    client,
    close: async () => {
      await client.end({ timeout: 5 });
    },
  };
}

/** A connection that receives Postgres notifications (LISTEN). */
export interface NotificationListener {
  /**
   * Listens on `channel`. `onListen` runs once listening starts and again
   * after every reconnect: notifications sent while disconnected are lost,
   * so a caller can resync then.
   */
  listen(
    channel: string,
    onNotify: (payload: string) => void,
    onListen: () => void,
  ): Promise<void>;
  close(): Promise<void>;
}

/**
 * Opens one dedicated connection for LISTEN. postgres.js reconnects it and
 * listens again on its own after a dropped connection.
 */
export function createNotificationListener(
  connectionString?: string,
): NotificationListener {
  const url = connectionString ?? process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set');
  }
  const client = postgres(url, { max: 1 });
  return {
    listen: async (channel, onNotify, onListen) => {
      await client.listen(channel, onNotify, onListen);
    },
    close: () => client.end({ timeout: 5 }),
  };
}
