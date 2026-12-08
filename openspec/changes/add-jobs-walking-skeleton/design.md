# Design

## Context

See proposal.md for why this slice comes first and what is out of scope; see `specs/jobs/spec.md` for the required behavior.

Current state: the repo is the full-stack template (NestJS 12 API, TanStack Start SPA, Drizzle + Postgres, Playwright), with a `todos` reference slice. `docker-compose.yml` runs Postgres only. There is no worker app and no Temporal dependency yet.

Constraints that shape this design:

- TypeScript 7 native `tsc`, ESM everywhere, `.js` import extensions, no Nest CLI (AGENTS.md).
- Temporal workflow code must be deterministic: no I/O, no Nest DI, no `Date.now()`/`Math.random()`.
- Everything runs with `docker compose up` + `pnpm dev`; infrastructure work stays minimal.
- The Temporal TypeScript SDK (latest release 1.27.0, per its GitHub releases) documents a TypeScript minimum of 5.7 and Node 20/22/24. Compatibility with TypeScript 7 output and ESM workflow modules is **not confirmed** by its docs.

```
 curl / Playwright                          browser (read-only)
        |  POST /jobs {scenario}                   |  GET /jobs (polling, 2s)
        v                                          v
 +------------------ apps/api (Nest, HTTP) ----------------------+
 | JobsService: insert job (queued)                              |
 |   -> JobWorkflowStarter.start(jobId, scenario)                |
 |   start fails -> mark job failed, respond 503                 |
 +---------------------------------------------------------------+
        |  gRPC :7233                         ^
        v                                     | SELECT
 [ temporal: server start-dev (compose) ]  [ postgres (compose) ]
        |  task queue                          ^
        v                                      | guarded UPDATEs
 +------------------ apps/worker (Nest, no HTTP) ----------------+
 | workflow processJob(input):                                   |
 |   markRunning -> simulateProcessing(scenario) -> markSucceeded|
 |   catch: markFailed(safe message) -> rethrow                  |
 +---------------------------------------------------------------+
```

## Goals / Non-Goals

**Goals:**

- Prove Temporal's TypeScript SDK works with this toolchain (TypeScript 7, ESM, NestJS 12) before any real processing depends on it.
- Establish the patterns later changes will reuse: how the API starts workflows, how activities get Nest DI, how workflow progress reaches Postgres, how failures reach the UI.
- Keep the e2e suite isolated from a running `pnpm dev`, as it is today.

**Non-Goals:**

- Pre-bundling workflow code at build time or any production worker packaging.
- Reconciling jobs whose status writes failed permanently (see Risks).
- Temporal observability beyond the dev server's Web UI.

## Decisions

### D1. Temporal runs as one compose service using the dev server

`temporalio/temporal:1.10.1` (the official image whose entrypoint is the `temporal` CLI) with command `server start-dev --ip 0.0.0.0 --db-filename /home/temporal/temporal.db`, ports 7233 (gRPC) and 8233 (Web UI), and a named volume at `/home/temporal`.

- The image runs as non-root user `temporal` (UID 1000). The database file goes in that user's home directory, which the image creates, so the volume is writable. Verify this during the infra task.
- `--ip 0.0.0.0` is required for port forwarding from the container; the UI binds to the same address by default.
- **Alternatives:** (a) install the Temporal CLI on the host and run `temporal server start-dev`: breaks "`docker compose up` runs everything" and adds a per-machine install step. (b) the full server (`auto-setup` + its own Postgres + separate UI container): production-like, but three more containers and real configuration for no learning benefit here.
- **Why:** smallest setup that keeps the local-first rule; SQLite persistence means workflow history survives `docker compose restart`.

### D2. Temporal is not hidden behind an interface

The project rule that external services sit behind an interface with a local stand-in and an AWS implementation is for _replaceable providers_ (storage, transcoding, AI). Temporal is the orchestration foundation: workflows are written against its programming model, so an interface would either leak Temporal semantics or hide durable execution behind a lowest common denominator.

- The API still depends on a small `JobWorkflowStarter` provider instead of calling the Temporal client directly. This is a seam for unit tests, not a provider abstraction.
- Local stand-in: the dev server (D1). Hosted equivalent: Temporal Cloud or a self-hosted cluster, which only needs different connection settings. Neither is in scope.
- This change adds no other external service; the processing step is a dummy.

### D3. Postgres is the source of truth for job status; the workflow writes it through activities

The API inserts the job row (`queued`) before starting the workflow. The workflow calls `markRunning`, `markSucceeded` and `markFailed` activities that update the row. `GET /jobs` and the UI read only Postgres.

- **Alternatives:** (a) read status from Temporal (`describe`/list workflows): no jobs table needed, but couples the API and UI to Temporal's visibility queries, makes list and filter behavior depend on Temporal's search attributes, and leaves nowhere to keep job data when real input and output arrive. (b) both: two sources of truth that can disagree.
- **Why:** keeps the UI independent of Temporal, gives later features (input/output, step progress, the workflow graph) a natural home in relational tables, and follows the rule that side effects live in activities.

### D4. Status writes are guarded so repeats and late writes are harmless

Activities can run more than once (Temporal retries after timeouts or worker crashes). Each write is a conditional `UPDATE`:

| Activity        | Sets                                    | Only when current status is |
| --------------- | --------------------------------------- | --------------------------- |
| `markRunning`   | `running`, `startedAt`                  | `queued`                    |
| `markSucceeded` | `succeeded`, `completedAt`              | `running`                   |
| `markFailed`    | `failed`, `completedAt`, `errorMessage` | `queued` or `running`       |

An update that matches no row is a no-op, not an error. `updatedAt` is set on every successful update. Timestamps come from the database (`now()`), never from workflow code.

- **Alternative:** unconditional updates plus a separate idempotency key table: more machinery for the same guarantee.
- **Why:** this enforces the "final statuses do not change" requirement in one place.

### D5. Workflow ID = job ID, started by workflow type name

The API starts `processJob` by name (a string constant in `@repo/contracts`), with workflow ID equal to the job id, the "fail" conflict policy (no second run while one is in progress) and the "reject duplicate" reuse policy (no new run after one has closed). Its input schema (`ProcessJobInput = { jobId, scenario }`) lives in `@repo/contracts` and is validated by the API's `JobWorkflowStarter` before starting, not inside the workflow, since Zod in the workflow sandbox adds bundle weight for no benefit.

- **Alternatives:** (a) a shared `@repo/workflows` package so the API can import the workflow function for full type inference: one more package and dependency rule, and the API's build would pull in workflow code. (b) a random workflow ID stored on the job: needs another column and loses idempotency.
- **Why:** using the job id gives "one processing run per job" for free and makes Temporal UI lookups trivial. Typing by name plus a shared input type is enough type safety at this size.

### D6. `apps/worker`: a Nest standalone app with workflows kept out of DI

```
apps/worker/src/
  main.ts                       NestFactory.createApplicationContext(WorkerModule), shutdown hooks
  worker.module.ts              ConfigModule, LoggerModule, DatabaseModule, activities
  temporal/
    temporal-worker.service.ts  creates Worker on bootstrap, runs it, shuts it down on SIGTERM
  activities/
    activities.ts               JobActivities interface (plain TS, no Nest imports)
    job-status.activities.ts    @Injectable: markRunning / markSucceeded / markFailed (uses @repo/db)
    processing.activities.ts    @Injectable: simulateProcessing(scenario)
  workflows/
    index.ts                    re-exports workflows (the workflowsPath entry)
    process-job.workflow.ts     imports only @temporalio/workflow and `type` imports
```

- Activities are Nest providers so they get DI (database, config, logger). The worker service binds their methods into the plain `activities` object Temporal expects.
- Workflows import the `JobActivities` interface as a type only, via `proxyActivities<JobActivities>()`, so no Nest or database code reaches the workflow bundle.
- Build and dev scripts mirror `apps/api` (plain `tsc`, `dist-dev` + `node --watch`).
- **Alternatives:** (a) host the worker inside `apps/api`: one process to run, but API and worker scale and fail separately in any real deployment, and an HTTP request should never compete with processing for the event loop. (b) a plain Node worker without Nest: simpler bootstrap, but activities would need hand-wired dependencies and could not share the API's Nest patterns (config validation, pino logging, the database module).
- **Why:** matches the architecture already recorded in CLAUDE.md and keeps the determinism boundary visible in the folder structure.

### D7. The worker bundles compiled `.js` workflow files at startup

`Worker.create({ workflowsPath })` points at `dist(-dev)/workflows/index.js`, which `tsc` has already compiled, rather than the `.ts` sources.

- **Alternatives:** (a) point at `.ts` sources and let the SDK's bundler transpile them: depends on the bundler's own TypeScript handling, which may not match TypeScript 7 settings. (b) pre-bundle with `bundleWorkflowCode` at build time and pass `workflowBundle`: the right production setup, but adds a build step now for no local benefit.
- **Why:** the bundler then only sees plain ESM JavaScript, which is the smallest surface for TypeScript 7 incompatibilities. Whether the SDK bundles an ESM package cleanly is the first spike task; the fallback is (b) or a CommonJS build for `workflows/` only.
- **Spike result (task 1.4):** confirmed, no fallback needed. With `@temporalio/*` 1.27.0, TypeScript 7.0 typechecks against the SDK types, and `Worker.create({ workflowsPath })` bundled the `tsc`-compiled ESM `dist/workflows/index.js` (webpack, under 1s, 1.77 MB bundle). A workflow calling an activity completed against the compose dev server. pnpm's skipped install scripts for `@swc/core` and `protobufjs` were not needed.

### D8. Retry and timeout policy

| Activity                                       | Timeout                                                | Retry                                                                 |
| ---------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------- |
| `simulateProcessing`                           | `startToCloseTimeout` 30s                              | 3 attempts, initial interval 1s, backoff 2                            |
| `markRunning` / `markSucceeded` / `markFailed` | `startToCloseTimeout` 10s, `scheduleToCloseTimeout` 5m | unlimited attempts within 5m, initial 1s, backoff 2, max interval 30s |

- `simulateProcessing` with `scenario: 'fail'` throws a **retryable** error on every attempt, so the e2e failure test exercises the whole retry path and finishes in about 3 seconds.
- Status writes are cheap and safe to repeat (D4), so they retry for much longer than the processing step; a brief database outage delays the status instead of losing it.
- **Alternative:** Temporal's default policy (unlimited retries): a failing job would never reach `failed`.

### D9. Failure modes and how errors reach the UI

| What breaks                                                | What is retried                                             | Job ends as                                        | How the user sees it                               |
| ---------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------- |
| Processing step throws                                     | Up to 3 attempts (D8)                                       | `failed` if all fail                               | status `failed` + `errorMessage` on the jobs page  |
| Worker crashes during an activity                          | Activity retried after its timeout                          | Same as above                                      | Delay only                                         |
| Worker not running                                         | Nothing fails; Temporal holds the task until a worker polls | Stays `queued`                                     | `queued` until the worker starts                   |
| Database down during a status write                        | Up to 5 min (D8)                                            | Status lands late                                  | Delay only                                         |
| Status write still failing after 5 min                     | No                                                          | Workflow fails; row may stay `running`             | Stale status (see Risks)                           |
| Temporal unreachable when `POST /jobs` starts the workflow | No                                                          | `failed` ("Could not start processing")            | 503 to the caller, `failed` on the page            |
| Start call times out but Temporal did start it             | No                                                          | `failed`; the workflow's guarded writes are no-ops | `failed`, while Temporal shows the run (see Risks) |

The workflow catches any failure, calls `markFailed` with the failure's message, then rethrows so Temporal also marks the run failed and the two views agree. Full details (stack, attempts) stay in Temporal's event history.

The workflow start in `POST /jobs` has a 5-second deadline (`START_DEADLINE_MS`). Without it, the Temporal client's own gRPC retry (10 attempts, backoff up to 5s) held the request for about 21 seconds when Temporal was down; with it the caller gets 503 in about 5 seconds. A normal start takes milliseconds, and the first start after Temporal comes back took about 3 seconds. (A shorter `connectTimeout` on the connection was tried first and made no difference, because the delay is in the call's retries, not the connect.)

`markFailed` itself makes the message safe before storing it: first non-empty line only, whitespace collapsed, truncated to `JOB_ERROR_MESSAGE_MAX_LENGTH` (500, in `@repo/contracts`). Doing this in the activity rather than the workflow puts the check where the data is written, so no caller can store a stack trace, and keeps `@repo/contracts` (and Zod) out of the workflow bundle.

### D10. Data model

```
jobs
  id             uuid  pk, default random      (also the Temporal workflow ID)
  status         varchar(20) not null default 'queued'  .$type<JobStatus>()
  error_message  text null
  created_at     timestamptz not null default now()
  updated_at     timestamptz not null default now()
  started_at     timestamptz null
  completed_at   timestamptz null
  index on created_at desc   (GET /jobs ordering)
```

- `scenario` is not stored: it only drives the dummy step and is passed in the workflow input, so it disappears with the dummy.
- **Alternative:** a native Postgres enum for `status`: stricter, but adding or renaming states needs enum migrations. The template already types string columns with `.$type<>()` from contracts.

### D11. The jobs page polls every 2 seconds

TanStack Query `refetchInterval: 2000` on the jobs list. Query's defaults pause it while the tab is hidden.

- **Alternatives:** poll only while some job is active: misses jobs created elsewhere, since the UI cannot create them itself. SSE or websockets: out of scope, and a later change can swap transport without touching the spec.

### D12. Configuration and e2e isolation

New env vars, validated by each app's Zod env schema: `TEMPORAL_ADDRESS` (default `localhost:7233`), `TEMPORAL_NAMESPACE` (default `default`), `TEMPORAL_TASK_QUEUE` (default `media-processing`).

- The e2e suite already runs its own API against a test database. It also gets its own worker (a Playwright `webServer` entry) on its own task queue (`media-processing-e2e`). Otherwise a worker from a running `pnpm dev` could pick up test jobs and write their status to the dev database.
- The worker has no HTTP endpoint for Playwright to wait on. That's acceptable: Temporal holds tasks until a worker polls, so tests simply wait for the job's final status with a timeout.
- The API connects to Temporal on first use, not at startup, so the API (and `GET /jobs`) keeps working while Temporal is down and the 503 path is reachable.

### D13. Database-backed unit tests run on PGlite

Code whose correctness lives in SQL, starting with the guarded status writes (D4), is unit tested against PGlite (`@electric-sql/pglite`, Postgres compiled to WebAssembly) through Drizzle's PGlite driver. A test file creates one in-memory instance in `beforeAll`, applies the real migrations from `@repo/db`, and truncates tables in `beforeEach`. The helper is shared as `@repo/db/testing` (`createTestDb()`), with PGlite as an optional peer dependency of `@repo/db` and a devDependency of each app whose tests use it.

- **Alternatives:** (a) mock Drizzle's query builder, as the template's todos tests do: no dependencies, but no SQL runs, so the guard (the whole point of D4) cannot be tested. (b) the Docker test database `app_db_test`: real Postgres, but `pnpm test` would then need `docker compose up`, unlike every other unit test.
- **Why:** real Postgres SQL and the real migrations, with no Docker for unit tests. Verified by removing `markRunning`'s guard: exactly its three no-op tests failed.
- **Limits:** single connection, so it cannot test concurrent transactions or locking; those would need the Docker database. Test-only, never used by the running apps.

### D14. Workflow tests run on Temporal's time-skipping test server

Workflow tests use `TestWorkflowEnvironment.createTimeSkipping()` from `@temporalio/testing` with mocked activities, so they test the workflow's orchestration (order of activities, retries, failure handling) on its own. The worker under test bundles the workflow's `.ts` source once per test file.

- The SDK downloads Temporal's test-server program (released with the Java SDK) to the system temp directory on first run and caches it for a day. First run about 12s, cached runs about 4s for the file.
- **Alternatives:** (a) `createLocal()`: also downloads a program (the Temporal CLI), and does not skip time, so the failure test waits for real retry backoff. (b) the compose Temporal server via `createFromExistingServer()`: no download, but `pnpm test` would need Docker, against D13's reasoning.
- **Why:** Temporal's standard setup for workflow unit tests; no Docker for `pnpm test`; skipped timers make the retry path instant. Verified by removing the `markFailed` call: both failure tests failed.

## Risks / Trade-offs

- [Temporal SDK may not bundle ESM workflows built by TypeScript 7] → spike first (task 1); fallbacks are pre-bundling (D7 b) or a CommonJS build of `workflows/` only.
- [A status write fails permanently and the job stays `running`] → accepted for the skeleton; a later change can add a reconciler that compares stale `running` jobs with Temporal's run status.
- [API marks a job `failed` after a start timeout that actually started the workflow] → guarded writes keep the job `failed`, so the API's answer holds; the orphan run is visible in the Temporal UI. A transactional outbox would remove this window and is listed as out of scope.
- [`pnpm test:e2e` now needs Temporal running] → same precondition as Postgres today (`docker compose up`); document it in `docs/testing.md`.
- [The `scenario` field leaks a test knob into the public contract] → marked temporary in the proposal and contracts; removed when real job input arrives.
- [The `temporalio/temporal` Dockerfile read was from the CLI's main branch and may differ from 1.10.1] → the infra task verifies the volume path is writable.

## Migration Plan

New table and a new compose service; nothing existing changes. Run `docker compose up -d` (pulls the Temporal image), then `pnpm db:migrate`. Rollback: drop the `jobs` migration and remove the service.
