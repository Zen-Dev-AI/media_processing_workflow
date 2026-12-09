// Test-only workflows standing in for processJob runs in each end state the
// reconciler reads. Bundled by reconcile.activities.spec.ts.
import type { ProcessJobResult } from '@repo/contracts/processing';
import { ApplicationFailure, condition } from '@temporalio/workflow';

export async function runsUntilStopped(): Promise<void> {
  await condition(() => false);
}

export async function completesWith(
  result: ProcessJobResult,
): Promise<ProcessJobResult> {
  return result;
}

export async function failsWith(message: string): Promise<never> {
  throw ApplicationFailure.nonRetryable(message, 'StepFailed');
}
