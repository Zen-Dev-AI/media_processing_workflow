import { temporalConnectionOptions } from './temporal-connection.js';

describe('temporalConnectionOptions (add-staging-stage D8)', () => {
  it('connects to the local dev server without TLS or a key', () => {
    expect(
      temporalConnectionOptions({
        TEMPORAL_ADDRESS: 'localhost:7233',
        TEMPORAL_TLS: false,
        TEMPORAL_API_KEY: undefined,
      }),
    ).toEqual({ address: 'localhost:7233', tls: false });
  });

  it('connects to Temporal Cloud with TLS and the API key', () => {
    expect(
      temporalConnectionOptions({
        TEMPORAL_ADDRESS: 'ns.acct.tmprl.cloud:7233',
        TEMPORAL_TLS: true,
        TEMPORAL_API_KEY: 'key',
      }),
    ).toEqual({
      address: 'ns.acct.tmprl.cloud:7233',
      tls: true,
      apiKey: 'key',
    });
  });
});
