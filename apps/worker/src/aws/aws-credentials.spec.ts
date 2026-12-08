import {
  fromNodeProviderChain,
  fromTemporaryCredentials,
} from '@aws-sdk/credential-providers';

import { awsCredentials } from './aws-credentials.js';

vi.mock('@aws-sdk/credential-providers', () => ({
  fromNodeProviderChain: vi.fn(() => 'source-credentials'),
  fromTemporaryCredentials: vi.fn(() => 'role-credentials'),
}));

const ROLE_ARN = 'arn:aws:iam::111122223333:role/media-worker';

describe('awsCredentials', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("assumes the app's role, sourced from the developer's profile", () => {
    const credentials = awsCredentials({
      region: 'us-east-1',
      roleArn: ROLE_ARN,
      roleSessionName: 'media-worker',
      profile: 'default',
    });

    expect(credentials).toBe('role-credentials');
    expect(fromNodeProviderChain).toHaveBeenCalledWith({ profile: 'default' });
    expect(fromTemporaryCredentials).toHaveBeenCalledWith({
      params: { RoleArn: ROLE_ARN, RoleSessionName: 'media-worker' },
      masterCredentials: 'source-credentials',
      clientConfig: { region: 'us-east-1' },
    });
  });

  it('uses the default chain as is when no role is set', () => {
    const credentials = awsCredentials({
      region: 'us-east-1',
      roleSessionName: 'media-worker',
    });

    expect(credentials).toBe('source-credentials');
    expect(fromNodeProviderChain).toHaveBeenCalledWith({});
    expect(fromTemporaryCredentials).not.toHaveBeenCalled();
  });

  it('uses the profile directly when no role is set', () => {
    awsCredentials({
      region: 'us-east-1',
      roleSessionName: 'media-worker',
      profile: 'sandbox',
    });

    expect(fromNodeProviderChain).toHaveBeenCalledWith({ profile: 'sandbox' });
    expect(fromTemporaryCredentials).not.toHaveBeenCalled();
  });
});
