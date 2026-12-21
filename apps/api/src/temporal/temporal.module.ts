import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client, Connection } from '@temporalio/client';
import type { EnvConfig } from '../config/env.schema.js';
import { temporalConnectionOptionsFrom } from './temporal-connection.js';

export const TEMPORAL_CLIENT = Symbol('TEMPORAL_CLIENT');

/**
 * Provides a Temporal client whose connection is opened on first use, not at
 * startup (design D12). The API therefore starts, and `GET /jobs` keeps
 * working, while Temporal is down; starting a workflow then fails and the
 * upload event is retried (add-media-upload-ingestion design D7).
 */
@Module({
  providers: [
    {
      provide: TEMPORAL_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>): Client =>
        new Client({
          connection: Connection.lazy(temporalConnectionOptionsFrom(config)),
          namespace: config.get('TEMPORAL_NAMESPACE', { infer: true }),
        }),
    },
  ],
  exports: [TEMPORAL_CLIENT],
})
export class TemporalModule implements OnApplicationShutdown {
  constructor(@Inject(TEMPORAL_CLIENT) private readonly client: Client) {}

  // Closed after every onModuleDestroy hook, so the upload event consumer
  // can finish a workflow start before the connection goes away.
  async onApplicationShutdown(): Promise<void> {
    await this.client.connection.close();
  }
}
