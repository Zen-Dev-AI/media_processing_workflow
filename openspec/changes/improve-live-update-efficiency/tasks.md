# Tasks

## 1. Contracts and database

- [x] 1.1 In `packages/contracts/src/job-events.ts`, add `JOB_CHANGE_PARTS` (`'job'`, `'steps'`) and `parts` to `JobChangedEventSchema` (non-empty, no duplicates) and to the `JobEvent` type (D3). Unit-test the schema: each part alone, both, empty or unknown or duplicated parts rejected. Verify with `pnpm --filter @repo/contracts test`.
- [x] 1.2 Add a Drizzle custom migration (`drizzle-kit generate --custom`) that replaces `notify_job_changed()` so it sends `job:<id>` for `jobs` and `steps:<job_id>` for `job_steps` (D1), with a comment explaining why. Update the PGlite trigger spec (`job-change-trigger.spec.ts`): a job insert or update notifies `job:<id>`; a step update notifies `steps:<job id>`; a guarded update that matches no row sends nothing. Apply with `pnpm db:migrate` and check the payload by hand (`LISTEN job_changed;` in psql, then `UPDATE jobs ...`).

## 2. API: parse and batch

- [x] 2.1 Make `PostgresJobChangeFeed` parse the `job:`/`steps:` payloads into `{ type: 'job-changed', jobId, parts }` and log and ignore anything else, including a bare id (D1). Extend `postgres-job-change-feed.spec.ts` for both prefixes and the rejected forms.
- [x] 2.2 Replace `JobEventStreams`' `map(formatEvent), share()` with the shared batching pipeline from D2: a 250 ms window opened by the first `job-changed` event, merged per job with the union of parts, written to every stream as one string; `resync` drops the pending window and goes out at once; feed completion drops the pending window and ends streams. Unit-test with the fake feed and fake timers: a burst within 250 ms gives one write with one event per job and combined parts; steady events still flush every 250 ms; `resync` is immediate and cancels the pending window; two streams get the same single write.
- [x] 2.3 Update `job-events.controller.spec.ts` for the new data shape (an emitted change arrives as `{"jobId":...,"parts":[...]}` after the window). Verify by hand: `curl -N -H "Authorization: Bearer <token>" localhost:3001/job-events` during a transcode shows at most one batch every 250 ms, with `"steps"` on progress-only events.

## 3. Web

- [x] 3.1 Pass `parts` through `JobEventStream` (`apps/web/src/api/job-events.ts`), parsing with the updated schema; update `job-events.spec.ts`.
- [x] 3.2 Make `createJobInvalidator` merge parts per job and refetch the jobs list only when a batch has a `"job"` part, each named job's detail always, and everything on `resync` (D4). Unit-test: a steps-only batch refetches only the job's detail; a batch with a `"job"` part also refetches the list; `resync` unchanged.

## 4. End to end and docs

- [ ] 4.1 Extend `apps/e2e/tests/live-updates.spec.ts`: the stream's `job-changed` data for an upload includes `parts` with `"job"`, and step events have `"steps"`. Run the live update tests with the `e2e` stage deployed (`pnpm infra:deploy e2e`, then `pnpm test:e2e -- live-updates`).
- [ ] 4.2 Update `docs/architecture.md` (Live Job Updates: payload, batching, list vs job refetches) and `docs/testing.md` (live update tests).

## 5. Verification

- [ ] 5.1 Run from the repository root: `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check`, `pnpm turbo test`, and `pnpm db:generate` (no new changes) and `pnpm db:migrate`.
- [ ] 5.2 Run `pnpm test:e2e` twice in a row with the `e2e` stage deployed; both runs pass. Then decide with the user whether to destroy the `dev` and `e2e` stages.

## Workflow follow-up

- Archive the change once verified, syncing the `job-updates` delta into `openspec/specs`.
