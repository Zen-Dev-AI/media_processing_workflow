import { SQSClient } from '@aws-sdk/client-sqs';
import { TranscribeClient } from '@aws-sdk/client-transcribe';
import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env.schema.js';
import { awsClientOptions } from './aws-credentials.js';

export const SQS_CLIENT = Symbol('SQS_CLIENT');
export const TRANSCRIBE_CLIENT = Symbol('TRANSCRIBE_CLIENT');

type Config = ConfigService<EnvConfig, true>;

/** Clients for the managed analysis services and their events (add-captions). */
@Module({
  providers: [
    {
      provide: SQS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: Config) => new SQSClient(awsClientOptions(config)),
    },
    {
      provide: TRANSCRIBE_CLIENT,
      inject: [ConfigService],
      useFactory: (config: Config) =>
        new TranscribeClient(awsClientOptions(config)),
    },
  ],
  exports: [SQS_CLIENT, TRANSCRIBE_CLIENT],
})
export class AnalysisClientsModule implements OnApplicationShutdown {
  constructor(
    @Inject(SQS_CLIENT) private readonly sqs: SQSClient,
    @Inject(TRANSCRIBE_CLIENT) private readonly transcribe: TranscribeClient,
  ) {}

  // After every onModuleDestroy hook, like the S3 client.
  onApplicationShutdown(): void {
    this.sqs.destroy();
    this.transcribe.destroy();
  }
}
