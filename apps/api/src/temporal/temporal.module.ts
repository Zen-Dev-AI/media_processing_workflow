import { Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client, Connection } from '@temporalio/client';
import type { EnvConfig } from '../config/env.schema.js';

export const TEMPORAL_CLIENT = Symbol('TEMPORAL_CLIENT');

/**
 * Provides a Temporal client whose connection is opened on first use, not at
 * startup (design D12). The API therefore starts, and `GET /jobs` keeps
 * working, while Temporal is down; starting a workflow then fails and the job
 * is marked failed (spec: "Job fails when processing cannot be started").
 */
@Module({
  providers: [
    {
      provide: TEMPORAL_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>): Client =>
        new Client({
          connection: Connection.lazy({
            address: config.get('TEMPORAL_ADDRESS', { infer: true }),
          }),
          namespace: config.get('TEMPORAL_NAMESPACE', { infer: true }),
        }),
    },
  ],
  exports: [TEMPORAL_CLIENT],
})
export class TemporalModule implements OnModuleDestroy {
  constructor(@Inject(TEMPORAL_CLIENT) private readonly client: Client) {}

  async onModuleDestroy(): Promise<void> {
    await this.client.connection.close();
  }
}
