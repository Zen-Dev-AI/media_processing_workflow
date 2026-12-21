import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client, Connection } from '@temporalio/client';
import type { EnvConfig } from '../config/env.schema.js';
import { temporalConnectionOptionsFrom } from './temporal-connection.js';

export const TEMPORAL_CLIENT = Symbol('TEMPORAL_CLIENT');

/**
 * A Temporal client next to the worker's own connection
 * (add-processing-pipeline design D10): the reconciler describes runs with
 * it, and the worker creates the `reconcile-jobs-<task queue>` Schedule with it.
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
export class TemporalClientModule implements OnApplicationShutdown {
  constructor(@Inject(TEMPORAL_CLIENT) private readonly client: Client) {}

  // After every onModuleDestroy hook: in-flight reconcile activities finish
  // before the connection goes away.
  async onApplicationShutdown(): Promise<void> {
    await this.client.connection.close();
  }
}
