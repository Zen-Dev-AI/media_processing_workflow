import type { EnvConfig } from '../config/env.schema.js';

/** The connection settings both Temporal connection types accept. */
export interface TemporalConnectionOptions {
  readonly address: string;
  readonly tls: boolean;
  readonly apiKey?: string;
}

/**
 * Where and how to connect to Temporal: the local dev server without TLS, or
 * Temporal Cloud's namespace endpoint with TLS and an API key
 * (add-staging-stage D8). The namespace is set on the Client or Worker.
 */
export function temporalConnectionOptions(
  config: Pick<
    EnvConfig,
    'TEMPORAL_ADDRESS' | 'TEMPORAL_TLS' | 'TEMPORAL_API_KEY'
  >,
): TemporalConnectionOptions {
  return {
    address: config.TEMPORAL_ADDRESS,
    tls: config.TEMPORAL_TLS,
    ...(config.TEMPORAL_API_KEY === undefined
      ? {}
      : { apiKey: config.TEMPORAL_API_KEY }),
  };
}

/** Reads the settings through Nest's ConfigService. */
export function temporalConnectionOptionsFrom(config: {
  get<K extends keyof EnvConfig>(
    key: K,
    options: { infer: true },
  ): EnvConfig[K];
}): TemporalConnectionOptions {
  return temporalConnectionOptions({
    TEMPORAL_ADDRESS: config.get('TEMPORAL_ADDRESS', { infer: true }),
    TEMPORAL_TLS: config.get('TEMPORAL_TLS', { infer: true }),
    TEMPORAL_API_KEY: config.get('TEMPORAL_API_KEY', { infer: true }),
  });
}
