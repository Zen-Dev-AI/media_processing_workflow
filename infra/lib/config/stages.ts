/**
 * The stages this CDK app deploys. Each stage is one instance of
 * `MediaIngestionStack` with its own buckets, queues and roles.
 * See openspec/changes/add-aws-dev-environment/design.md (D2).
 */
export const STAGES = {
  dev: { webOrigin: 'http://localhost:3000' },
  e2e: { webOrigin: 'http://localhost:3100' },
} as const;

export type StageName = keyof typeof STAGES;

export const STAGE_NAMES = Object.keys(STAGES) as StageName[];

export function isStageName(value: string): value is StageName {
  return Object.hasOwn(STAGES, value);
}

export function stackNameFor(stage: StageName): string {
  return `MediaIngestion-${stage}`;
}
