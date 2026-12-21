/**
 * The stages this CDK app deploys. Each stage is one instance of
 * `MediaIngestionStack` with its own buckets, queues and roles.
 *
 * - Local stages (`dev`, `e2e`) hold only storage, events and roles; the
 *   apps run on the developer's machine (add-aws-dev-environment D2).
 * - A deployed stage (`staging`) also runs the apps, the database and the
 *   public entry point in AWS (add-staging-stage D1).
 */

export interface LocalStageConfig {
  readonly deployed: false;
  /** The local web app's origin, allowed by the buckets' CORS rules. */
  readonly webOrigin: string;
}

export interface TemporalCloudConfig {
  /** The namespace's gRPC endpoint, `<namespace>.<account>.tmprl.cloud:7233`. */
  readonly address: string;
  readonly namespace: string;
  /**
   * The Secrets Manager secret holding the API key. The developer creates
   * and owns it; destroying the stage leaves it (deployed-stage spec).
   */
  readonly apiKeySecretName: string;
  /** The JSON field of that secret with the key. */
  readonly apiKeySecretField: string;
}

export interface DeployedStageConfig {
  readonly deployed: true;
  readonly temporal: TemporalCloudConfig;
}

export type StageConfig = LocalStageConfig | DeployedStageConfig;

export const STAGES = {
  dev: { deployed: false, webOrigin: 'http://localhost:3000' },
  e2e: { deployed: false, webOrigin: 'http://localhost:3100' },
  staging: {
    deployed: true,
    temporal: {
      address: 'space1.tm5a6.tmprl.cloud:7233',
      namespace: 'space1.tm5a6',
      apiKeySecretName: 'prod/temporal/api_key',
      apiKeySecretField: 'temporal_key',
    },
  },
} as const satisfies Record<string, StageConfig>;

export type StageName = keyof typeof STAGES;

export const STAGE_NAMES = Object.keys(STAGES) as StageName[];

/** Stages whose apps run locally: the only ones `.env` files point at. */
export type LocalStageName = {
  [K in StageName]: (typeof STAGES)[K] extends LocalStageConfig ? K : never;
}[StageName];

export const LOCAL_STAGE_NAMES = STAGE_NAMES.filter(
  (stage): stage is LocalStageName => !STAGES[stage].deployed,
);

export function isStageName(value: string): value is StageName {
  return Object.hasOwn(STAGES, value);
}

export function isLocalStageName(value: string): value is LocalStageName {
  return (LOCAL_STAGE_NAMES as string[]).includes(value);
}

export function stackNameFor(stage: StageName): string {
  return `MediaIngestion-${stage}`;
}

/**
 * The stages one `cdk` run synthesizes (add-staging-stage D1): the one named
 * by `-c stage=<name>`, or the local stages when none is named. A deployed
 * stage bundles the web build, so it's synthesized only when asked for.
 */
export function stagesToSynthesize(
  contextValue: unknown,
): readonly StageName[] {
  if (contextValue === undefined) {
    return LOCAL_STAGE_NAMES;
  }
  if (typeof contextValue !== 'string' || !isStageName(contextValue)) {
    throw new Error(
      `Unknown stage ${JSON.stringify(contextValue)} in -c stage=. Stages: ${STAGE_NAMES.join(', ')}`,
    );
  }
  return [contextValue];
}
