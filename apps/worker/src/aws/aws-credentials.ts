import {
  fromNodeProviderChain,
  fromTemporaryCredentials,
} from '@aws-sdk/credential-providers';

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
