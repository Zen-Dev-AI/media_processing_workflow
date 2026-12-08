# Testing

This monorepo combines **Vitest 4** for fast unit tests and **Playwright** for end-to-end browser and API contract tests.

## Unit Tests (`Vitest`)

- Configured in `apps/api/vitest.config.ts` and `apps/worker/vitest.config.ts` with `globals: true` and Vite 8 `resolve.tsconfigPaths: true`.
- Unit tests live alongside source files as `*.spec.ts` (excluded from production builds by each app's `tsconfig.build.json`).
- **Database tests use PGlite:** `createTestDb()` from `@repo/db/testing` runs the real migrations against an in-memory Postgres (WebAssembly), so they need no Docker. Call `reset()` between tests and `close()` at the end.
- **Workflow tests** (`apps/worker/src/workflows/*.spec.ts`) run on Temporal's time-skipping test server (`TestWorkflowEnvironment.createTimeSkipping()`) with mocked activities, so retries and backoff finish instantly. The SDK downloads the test server binary on first run.
- **External services are faked at their interface** (`UploadStorage`, `UploadEventSource`, `MediaStorage`, `MediaProbe`). The S3 implementations are tested with a real `S3Client` whose `send` is stubbed, so commands are built by the SDK but never leave the process.
- **ffprobe tests run the real ffprobe** (`apps/worker/src/probe/ffprobe-media-probe.spec.ts`), so FFmpeg must be installed (see `docs/running-locally.md`; set `FFPROBE_PATH` if it is not on `PATH`). They serve `test-fixtures/media` over a local HTTP server, as signed S3 URLs are served in production. The mapping from ffprobe JSON to `MediaMetadata` is tested separately from recorded output.

### Shared test media (`test-fixtures/media`)

Tiny generated files used by the worker's ffprobe tests and the e2e suite: `clip.mp4` (video and audio), `tone.m4a` (audio only) and `not-media.mp4` (plain text). `test-fixtures/media/README.md` lists their expected ffprobe results and the commands that regenerate them.

Run all unit tests via Turborepo:

```bash
pnpm test
```

Run in watch mode for the API:

```bash
pnpm --filter @repo/api test:watch
```

## Playwright E2E Tests (`apps/e2e`)

Playwright tests live in `apps/e2e/tests/` and are configured in `apps/e2e/playwright.config.ts`:

- **Isolated from dev:** settings live in `apps/e2e/setup/env.ts`. The suite uses its own database (`app_db_test`, override with `E2E_DATABASE_URL`; the name must end in `_test`) and starts its own servers: `@repo/api` on `http://localhost:3101`, `@repo/web` on `http://localhost:3100`, and a `@repo/worker`. It never reuses running servers, so it is safe to run while `pnpm dev` is up.
- **Temporal:** the jobs and upload tests need the Temporal dev server from `docker compose up` (`localhost:7233`). The suite's API and worker use their own task queue, `media-processing-e2e` (override with `E2E_TEMPORAL_TASK_QUEUE`), so a dev worker on `media-processing` never picks up e2e jobs, and the e2e worker never touches dev jobs. The worker has no HTTP port, so Playwright waits for its `Polling task queue` log line before starting the tests.
- **LocalStack and FFmpeg:** uploads go through LocalStack from `docker compose up` (`localhost:4566`, override with `E2E_AWS_ENDPOINT_URL`). The suite's API and worker use the e2e-only resources the init script creates: buckets `ingest-e2e` and `media-e2e` and queue `ingest-events-e2e`. A dev API never sees e2e upload events, and the e2e API never sees dev ones. The e2e worker runs ffprobe, so FFmpeg must be installed (or `FFPROBE_PATH` set).
- **Global setup (`apps/e2e/setup/global-setup.ts`):** creates `app_db_test` if missing, applies migrations with `runMigrations()` from `@repo/db`, and purges `ingest-events-e2e`, so events left by an interrupted run cannot create jobs. It fails with a hint if LocalStack is not running.
- **Database Fixture (`apps/e2e/fixtures/db.fixture.ts`):** Extends `@playwright/test` with `db` and `resetDb` fixtures using `createDb()` from `@repo/db`. Each test resets `todos` and `jobs` via `TRUNCATE TABLE todos, jobs RESTART IDENTITY CASCADE` for deterministic runs.
- **Contract Assertions:** API tests parse responses with Zod schemas imported from `@repo/contracts` (`TodoResponseSchema`, `JobListResponseSchema`, etc.).
- **Uploads in tests:** `apps/e2e/fixtures/uploads.ts` does what the browser does: `POST /uploads`, then a multipart post to storage with the signed fields first and the file last. Page tests pick files with `setInputFiles`, so the real form and the real storage upload run.
- **Waiting for upload events and workflows:** a job appears only after storage's event reaches the queue and the API's consumer handles it, and it finishes after the worker promotes and probes the file. This usually takes a second or two. API tests poll `GET /jobs` with `expect.poll` until the job is final, and page tests rely on the page's own polling with a longer `toHaveText` timeout (`FINAL_STATUS_TIMEOUT_MS`).
- **Proving that nothing happened:** for cases that must not create a job (storage rejects the upload, an event for a missing object), the test waits a few seconds (`NO_JOB_WAIT_MS`), longer than the consumer takes to handle a real event, and then checks that `GET /jobs` is empty.
- **Duplicate events:** `sendUploadEvent` sends an S3 event to `ingest-events-e2e` by hand, as a redelivered notification would arrive.

### Running E2E Tests Locally

1. Make sure FFmpeg is installed (`ffprobe -version` works) and the LocalStack token is in the root `.env` (see `docs/running-locally.md`). Then start PostgreSQL, Temporal and LocalStack and wait until they are healthy (the suite creates and migrates its own database; LocalStack's init script creates the e2e buckets and queue):
   ```bash
   docker compose up -d --wait
   ```
2. Install Chromium (first time only):
   ```bash
   pnpm --filter @repo/e2e exec playwright install chromium
   ```
3. Build shared packages and run Playwright:
   ```bash
   pnpm build
   pnpm test:e2e
   ```
4. To debug interactively with Playwright UI:
   ```bash
   pnpm --filter @repo/e2e test:e2e:ui
   ```
