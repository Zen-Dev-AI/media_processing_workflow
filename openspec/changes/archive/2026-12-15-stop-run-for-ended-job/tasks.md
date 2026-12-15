# Tasks

The order follows the vertical slice. There is no contracts, db, API or web work: the change is in the worker only (`markRunning` and `processJob`). Nothing needs the AWS stages except the e2e run in 3.2.

## 1. Worker: `markRunning` reports the status (D1)

- [x] 1.1 In `apps/worker/src/activities/activities.ts`, change `markRunning` to return `Promise<JobStatus | null>` and update its doc comment: the job's status after the update, or `null` when there is no such job.
- [x] 1.2 In `job-status.activities.ts`, return the status that `markRunning` already reads inside its transaction (`null` when no row), keeping the guarded update, the step-row insert and the log line as they are.
- [x] 1.3 Extend `job-status.activities.spec.ts` (PGlite): a `queued` job returns `running`; a repeat returns `running` and leaves the step rows unchanged; a `failed` job returns `failed`, stays `failed` with its message, and gets no step rows; an unknown id returns `null`.

## 2. Worker: `processJob` stops for a job that is not running (D2, D3)

- [x] 2.1 In `process-job.workflow.ts`, after `markRunning`, throw a non-retryable `ApplicationFailure` with type `JobNotRunnable` and message `Job is <status>; processing skipped` (`missing` for `null`) when the result is defined and not `running`. Treat `undefined` as "continue", with a comment pointing to D3. Rethrow `JobNotRunnable` from the catch block without calling `markFailed`, like `StepFailed`.
- [x] 2.2 Extend `process-job.workflow.spec.ts` (time-skipping server, mocked activities):
  - `markRunning` returning `failed`: the run fails with `JobNotRunnable` and the message, and no other activity is called (no promote, probe, outputs, `markFailed` or `markAwaitingReview`).
  - `null`: the same, with `Job is missing; processing skipped`.
  - `undefined` (a result recorded before this change): the run continues and reaches the review gate as today.
  - The existing default mock returns `running`, and the existing tests still pass.

## 3. Docs and end to end

- [x] 3.1 Update `system-design/`: drop the gap from `10-failure-modes.md` (known gaps) and describe the new behavior where the start-timeout window is discussed (`04-upload-and-ingestion.md`, `06-consistency-and-idempotency.md`, `12-interview-questions.md`). Add D3's replay-compatibility point to the determinism section of `05-workflow-orchestration.md`.
- [x] 3.2 Run `pnpm test:e2e` with the `e2e` stage deployed. All tests still pass. There is no new e2e test, because the e2e suite cannot make a start time out yet still reach Temporal, and it has no Temporal client. The scenario is covered by 1.3 and 2.2.

## 4. Verification

- [x] 4.1 Run from the repository root: `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check` and `pnpm turbo test`. Then decide with the user whether to destroy the `e2e` stage.

## Workflow follow-up

- Archive the change once verified, syncing the `jobs` delta into `openspec/specs`.
