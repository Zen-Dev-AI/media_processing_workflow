import { S3Client } from '@aws-sdk/client-s3';
import { SQSClient } from '@aws-sdk/client-sqs';
import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env.schema.js';

export const S3_CLIENT = Symbol('S3_CLIENT');
export const SQS_CLIENT = Symbol('SQS_CLIENT');

type Config = ConfigService<EnvConfig, true>;

interface ClientConfig {
  region: string;
  endpoint?: string;
  credentials?: { accessKeyId: string; secretAccessKey: string };
}

/**
 * Settings shared by every AWS client (LocalStack or AWS). Access keys are
 * passed explicitly when configured: ConfigModule only exposes validated
 * variables, so the SDK would not find them in `process.env` on its own.
 * Without them the SDK's default provider chain applies (an IAM role on AWS).
 */
function clientConfig(config: Config): ClientConfig {
  const endpoint = config.get('AWS_ENDPOINT_URL', { infer: true });
  const accessKeyId = config.get('AWS_ACCESS_KEY_ID', { infer: true });
  const secretAccessKey = config.get('AWS_SECRET_ACCESS_KEY', { infer: true });
  return {
    region: config.get('AWS_REGION', { infer: true }),
    ...(endpoint ? { endpoint } : {}),
    ...(accessKeyId && secretAccessKey
      ? { credentials: { accessKeyId, secretAccessKey } }
      : {}),
  };
}

/**
 * AWS SDK clients configured from env (design D3). The same code talks to
 * LocalStack locally and to AWS in the cloud; only the config differs.
 */
@Module({
  providers: [
    {
      provide: S3_CLIENT,
      inject: [ConfigService],
      useFactory: (config: Config): S3Client =>
        new S3Client({
          ...clientConfig(config),
          forcePathStyle: config.get('S3_FORCE_PATH_STYLE', { infer: true }),
        }),
    },
    {
      provide: SQS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: Config): SQSClient =>
        new SQSClient(clientConfig(config)),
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
