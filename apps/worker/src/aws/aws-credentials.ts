import {
  fromNodeProviderChain,
  fromTemporaryCredentials,
} from '@aws-sdk/credential-providers';

import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../config/env.schema.js';

export type AwsCredentialsProvider = ReturnType<typeof fromNodeProviderChain>;

export interface AwsCredentialsOptions {
  readonly region: string;
  /** The app's IAM role in a deployed stage; unset to use the default chain. */
  readonly roleArn?: string | undefined;
  /** Shown in CloudTrail for the app's calls (for example `media-worker`). */
  readonly roleSessionName: string;
  /** Profile for the source credentials (the developer's SSO sign-in). */
  readonly profile?: string | undefined;
}

/**
 * Credentials for the app's AWS clients (design D6 of add-aws-dev-environment).
 *
 * - With a role ARN, the app assumes its own least-privilege role, using the
 *   developer's profile as the source. The temporary credentials are cached
 *   and refreshed before they expire.
 * - Without one, the SDK's default provider chain applies: the profile when
 *   one is set, otherwise the usual sources (a deployed task's role).
 *
 * Variables are passed explicitly because ConfigModule only exposes the ones
 * the env schema declares.
 */
export function awsCredentials(
  options: AwsCredentialsOptions,
): AwsCredentialsProvider {
  const source = fromNodeProviderChain(
    options.profile ? { profile: options.profile } : {},
  );
  if (!options.roleArn) return source;
  return fromTemporaryCredentials({
    params: {
      RoleArn: options.roleArn,
      RoleSessionName: options.roleSessionName,
    },
    masterCredentials: source,
    clientConfig: { region: options.region },
  });
}

/** Region and credentials for any of the worker's AWS clients, from env. */
export function awsClientOptions(config: ConfigService<EnvConfig, true>): {
  region: string;
  credentials: AwsCredentialsProvider;
} {
  const region = config.get('AWS_REGION', { infer: true });
  return {
    region,
    credentials: awsCredentials({
      region,
      roleArn: config.get('AWS_ROLE_ARN', { infer: true }),
      roleSessionName: config.get('AWS_ROLE_SESSION_NAME', { infer: true }),
      profile: config.get('AWS_PROFILE', { infer: true }),
    }),
  };
}
