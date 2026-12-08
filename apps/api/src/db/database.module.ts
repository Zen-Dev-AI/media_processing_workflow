import {
  Global,
  Inject,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createDb, type Database, type DbConnection } from '@repo/db';
import type { EnvConfig } from '../config/env.schema.js';

export const DB_CONNECTION = Symbol('DB_CONNECTION');
export const DRIZZLE_DB = Symbol('DRIZZLE_DB');

@Global()
@Module({
  providers: [
    {
      provide: DB_CONNECTION,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>): DbConnection => {
        return createDb(config.get('DATABASE_URL', { infer: true }));
      },
    },
    {
      provide: DRIZZLE_DB,
      inject: [DB_CONNECTION],
      useFactory: (connection: DbConnection): Database => connection.db,
    },
  ],
  exports: [DRIZZLE_DB, DB_CONNECTION],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(
    @Inject(DB_CONNECTION) private readonly connection: DbConnection,
  ) {}

  // Closed after every onModuleDestroy hook, so work that stops there (the
  // upload event consumer) can finish its current database writes first.
  async onApplicationShutdown(): Promise<void> {
    await this.connection.close();
  }
}
