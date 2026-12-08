import { S3Client } from '@aws-sdk/client-s3';
import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env.schema.js';

export const S3_CLIENT = Symbol('S3_CLIENT');

type Config = ConfigService<EnvConfig, true>;

/**
 * S3 client configured from env, the same way as in apps/api (design D3).
 * Access keys are passed explicitly when configured: ConfigModule only
 * exposes validated variables, so the SDK would not find them on its own.
 */
@Module({
  providers: [
    {
      provide: S3_CLIENT,
      inject: [ConfigService],
      useFactory: (config: Config): S3Client => {
        const endpoint = config.get('AWS_ENDPOINT_URL', { infer: true });
        const accessKeyId = config.get('AWS_ACCESS_KEY_ID', { infer: true });
        const secretAccessKey = config.get('AWS_SECRET_ACCESS_KEY', {
          infer: true,
        });
        return new S3Client({
          region: config.get('AWS_REGION', { infer: true }),
          forcePathStyle: config.get('S3_FORCE_PATH_STYLE', { infer: true }),
          ...(endpoint ? { endpoint } : {}),
          ...(accessKeyId && secretAccessKey
            ? { credentials: { accessKeyId, secretAccessKey } }
            : {}),
        });
      },
    },
  ],
  exports: [S3_CLIENT],
})
export class S3Module implements OnApplicationShutdown {
  constructor(@Inject(S3_CLIENT) private readonly s3: S3Client) {}

  // Closed after every onModuleDestroy hook, so activities still running
  // while the Temporal worker drains can use the client.
  onApplicationShutdown(): void {
    this.s3.destroy();
  }
}
