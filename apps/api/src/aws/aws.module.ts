import { S3Client } from '@aws-sdk/client-s3';
import { SQSClient } from '@aws-sdk/client-sqs';
import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env.schema.js';
import {
  awsCredentials,
  type AwsCredentialsProvider,
} from './aws-credentials.js';

export const S3_CLIENT = Symbol('S3_CLIENT');
export const SQS_CLIENT = Symbol('SQS_CLIENT');
const AWS_CLIENT_CONFIG = Symbol('AWS_CLIENT_CONFIG');

type Config = ConfigService<EnvConfig, true>;

interface ClientConfig {
  region: string;
  credentials: AwsCredentialsProvider;
}

/**
 * AWS SDK clients for the stage in env (add-aws-dev-environment D6). Both
 * get their credentials the same way; each client caches its own role
 * session and refreshes it before it expires.
 */
@Module({
  providers: [
    {
      provide: AWS_CLIENT_CONFIG,
      inject: [ConfigService],
      useFactory: (config: Config): ClientConfig => {
        const region = config.get('AWS_REGION', { infer: true });
        return {
          region,
          credentials: awsCredentials({
            region,
            roleArn: config.get('AWS_ROLE_ARN', { infer: true }),
            roleSessionName: config.get('AWS_ROLE_SESSION_NAME', {
              infer: true,
            }),
            profile: config.get('AWS_PROFILE', { infer: true }),
          }),
        };
      },
    },
    {
      provide: S3_CLIENT,
      inject: [AWS_CLIENT_CONFIG],
      useFactory: (clientConfig: ClientConfig): S3Client =>
        new S3Client(clientConfig),
    },
    {
      provide: SQS_CLIENT,
      inject: [AWS_CLIENT_CONFIG],
      useFactory: (clientConfig: ClientConfig): SQSClient =>
        new SQSClient(clientConfig),
    },
  ],
  exports: [S3_CLIENT, SQS_CLIENT],
})
export class AwsModule implements OnApplicationShutdown {
  constructor(
    @Inject(S3_CLIENT) private readonly s3: S3Client,
    @Inject(SQS_CLIENT) private readonly sqs: SQSClient,
  ) {}

  // Closed after every onModuleDestroy hook, so in-flight work that stops in
  // onModuleDestroy (the upload event consumer) can still use the clients.
  onApplicationShutdown(): void {
    this.s3.destroy();
    this.sqs.destroy();
  }
}
