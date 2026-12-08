import { S3Client } from '@aws-sdk/client-s3';
import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env.schema.js';
import { awsCredentials } from './aws-credentials.js';

export const S3_CLIENT = Symbol('S3_CLIENT');

type Config = ConfigService<EnvConfig, true>;

/**
 * S3 client for the stage in env, the same way as in apps/api
 * (add-aws-dev-environment D6): the worker assumes its own role.
 */
@Module({
  providers: [
    {
      provide: S3_CLIENT,
      inject: [ConfigService],
      useFactory: (config: Config): S3Client => {
        const region = config.get('AWS_REGION', { infer: true });
        return new S3Client({
          region,
          credentials: awsCredentials({
            region,
            roleArn: config.get('AWS_ROLE_ARN', { infer: true }),
            roleSessionName: config.get('AWS_ROLE_SESSION_NAME', {
              infer: true,
            }),
            profile: config.get('AWS_PROFILE', { infer: true }),
          }),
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
