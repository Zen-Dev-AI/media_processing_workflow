# Tasks

## 1. Temporal infrastructure and toolchain spike

- [x] 1.1 Add the `temporal` service to `docker-compose.yml` (`temporalio/temporal:1.10.1`, `server start-dev --ip 0.0.0.0 --db-filename /home/temporal/temporal.db`, ports 7233/8233, named volume at `/home/temporal`) and verify `docker compose up -d` starts it, the Web UI loads on `http://localhost:8233`, and a test workflow run is still listed after `docker compose restart temporal`
- [x] 1.2 Add `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE` and `TEMPORAL_TASK_QUEUE` to `.env.example` and `.env`, and verify the values match the compose ports
- [x] 1.3 Scaffold `apps/worker` (`@repo/worker`: package.json, tsconfig/tsconfig.build mirroring `apps/api`, plain-`tsc` build and `dist-dev` + `node --watch` dev scripts) with all `@temporalio/*` packages pinned to one version confirmed on npm, and verify `pnpm --filter @repo/worker build` succeeds
- [x] 1.4 Spike: a throwaway hello-world workflow and activity, bundled from compiled `.js` via `workflowsPath` (design D7) and started with `temporal workflow execute` against the compose server, and verify it completes; if the ESM bundle fails, apply a D7 fallback and record the outcome in design.md before continuing
- [x] 1.5 Document the Temporal service (ports, Web UI, data volume, how to reset it) in `docs/running-locally.md`, and verify the documented commands run as written

## 2. Contracts (`@repo/contracts`)

- [x] 2.1 Add `packages/contracts/src/jobs.ts`: `JobStatusSchema`, `JobScenarioSchema` (marked temporary), `CreateJobRequestSchema` (scenario defaults to `succeed`), `JobResponseSchema`, `JobListResponseSchema`, `ProcessJobInputSchema`, and the `PROCESS_JOB_WORKFLOW` name constant; export it from `index.ts` and a `./jobs` subpath; verify `pnpm --filter @repo/contracts build` and typecheck pass

## 3. Database (`@repo/db`)

- [x] 3.1 Add the `jobs` table per design D10 (status typed with `.$type<JobStatus>()`, `created_at` index), run `pnpm db:generate` and `pnpm db:migrate`, and verify the generated SQL creates the table and index and the migration applies cleanly

## 4. Worker (`apps/worker`)

- [x] 4.1 Add the worker's Zod env schema, `ConfigModule`, pino logger and database module (same patterns as `apps/api`), and verify the worker starts and logs its config with `pnpm --filter @repo/worker dev`
- [x] 4.2 Implement `JobStatusActivities` (`markRunning`, `markSucceeded`, `markFailed`) with the guarded updates from design D4, and verify unit tests cover each transition plus the no-op cases (repeat after success, late `markRunning` after `failed`)
- [x] 4.3 Implement `ProcessingActivities.simulateProcessing(scenario)` (short sleep; `fail` throws a retryable error with a safe message), and verify unit tests cover both scenarios
- [x] 4.4 Implement the `processJob` workflow (design D6/D8/D9: activity options, catch -> `markFailed` with truncated message -> rethrow), importing only `@temporalio/workflow` and `type` imports, and verify workflow tests with `@temporalio/testing` (with mocked activities) cover the success path, the failure path calling `markFailed`, and the workflow ending as failed
- [x] 4.5 Implement `TemporalWorkerService` (create the worker on bootstrap with the bound activities and the configured task queue, shut down on SIGTERM), remove the spike code, and verify that with the worker running, `temporal workflow execute` of `processJob` for a manually inserted `queued` job moves the row to `succeeded`
- [x] 4.6 Add the worker to the `pnpm dev` pipeline and update `docs/architecture.md` (topology, dependency boundaries diagram, the workflow determinism rule), and verify `pnpm dev` starts the worker alongside the API and web app

## 5. API (`apps/api`)

- [x] 5.1 Add the Temporal env vars to the API env schema and a `TemporalModule` that provides a lazily connected Temporal client, and verify the API still starts and serves `/health` while the Temporal container is stopped
- [x] 5.2 Implement `JobWorkflowStarter` (starts `processJob` by name with workflow ID = job id and the fail-if-already-started policy), and verify a unit test asserts the start options with a mocked client
- [x] 5.3 Implement `JobsService` (insert `queued` -> start; on start failure mark `failed` with "Could not start processing" and throw a 503; list newest first with ISO timestamps) plus a `jobs.factory.ts`, and verify unit tests cover create, start-failure and list ordering with a fake starter
- [x] 5.4 Implement `JobsController` (`POST /jobs`, `GET /jobs` with `createZodDto` DTOs and `@ZodSerializerDto`) and register `JobsModule`, and verify with curl that `POST /jobs` returns 201 and the job reaches `succeeded` (and `failed` with `{"scenario":"fail"}`) in `GET /jobs` while `pnpm dev` runs

## 6. Web (`apps/web`)

- [x] 6.1 Add `src/api/jobs.ts` (ky calls parsed with `JobListResponseSchema`, a `jobKeys` factory, and query options with `refetchInterval: 2000`), and verify typecheck passes
- [x] 6.2 Add the read-only `pages/jobs/` page (table with status badge, timestamps, error message for failed jobs, empty state, no mutating controls) and a nav link, and verify in the browser that a job created with curl appears and updates to its final status without a reload

## 7. End-to-end tests (`apps/e2e`)

- [x] 7.1 Add a worker `webServer` entry using the test database and the `media-processing-e2e` task queue, pass the same queue to the e2e API, and add `jobs` to the `TRUNCATE` in `db.fixture.ts`; verify the existing todos suite still passes
- [x] 7.2 Add `tests/jobs.spec.ts`: API contract tests (create with default and `fail` scenario, 400 on an invalid scenario, list parsed with `@repo/contracts` schemas) and browser tests (a succeeding job and a failing job with its error message both reach their final status on the jobs page without a reload; no mutating controls), and verify `pnpm test:e2e` passes
- [x] 7.3 Update `docs/testing.md` with the Temporal precondition, the e2e worker and its separate task queue, and verify the documented steps run on a fresh `docker compose up`

## 8. Verification

- [ ] 8.1 Run `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check` and `pnpm turbo test`, and verify all pass
- [ ] 8.2 Run `pnpm test:e2e` with `docker compose up` and verify the full suite passes

## Workflow follow-up

- Archive the change once it is verified, so the `jobs` spec delta merges into `openspec/specs/jobs/spec.md`.
