# Proposal

## Why

When starting a job's processing run times out on every attempt, the API marks the job `failed` ("Could not start processing"). But a start that timed out may still have reached Temporal. In that case a run exists for a job that has already ended. The run does not notice, because `markRunning` reports nothing back. It then does all the work:

- it promotes the source, which deletes the upload;
- it runs every transcode, each write quietly ignored because the job is final;
- it waits at the review gate forever.

The reconciler checks only open jobs, so it never finds this run. The writes being ignored is designed behavior (guarded writes, walking-skeleton D9). The wasted processing and the run that never ends are not. The gap came up while writing `system-design/06-consistency-and-idempotency.md`.

## What Changes

- `markRunning` reports the job's status after its guarded update: `running`, or the status that stopped it (`failed`), or `null` if the job does not exist.
- `processJob` stops right after `markRunning` unless the job is `running`. It writes nothing more and does no media work: no promote, probe, transcodes or review gate. The run fails with a non-retryable failure saying why (for example `Job is failed; processing skipped`), so the Temporal UI shows a closed, failed run, matching the job.
- Runs already in flight are unaffected. Their recorded `markRunning` result has no status, and that is treated as "continue", so replaying them still produces the same commands.
- The system design docs drop this gap from their known-gaps lists and describe the new behavior.

Out of scope:

- The underlying window itself: a start that times out but succeeds. Closing it needs a transactional outbox or a workflow-first job creation. Both stay documented alternatives.
- Cleaning up the upload. It is not promoted, so it expires from the landing bucket after a day, as any abandoned upload does.
- Changing when the API gives up starting a run (5 deliveries) or the 5-second start deadline.
- Workflow versioning in general.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `jobs`: "Job fails when processing cannot be started" gains a scenario. When the job was marked failed but its run started anyway, the job stays `failed` and its source is not processed.

## Impact

- `apps/worker/src/activities/activities.ts` and `job-status.activities.ts`: `markRunning` returns `JobStatus | null` instead of `void`.
- `apps/worker/src/workflows/process-job.workflow.ts`: stop after `markRunning` when the job is not running. Its catch-all must not call `markFailed` for this case.
- Tests: `job-status.activities.spec.ts` (PGlite) and `process-job.workflow.spec.ts` (time-skipping server).
- Docs: `system-design/04`, `06`, `10` and `12`, which describe the gap.
- No API, contract, database schema, IAM or web change.
