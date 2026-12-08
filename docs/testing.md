# Testing

This monorepo combines **Vitest 4** for fast unit tests and **Playwright** for end-to-end browser and API contract tests.

## Unit Tests (`Vitest`)

- Configured in `apps/api/vitest.config.ts` and `apps/worker/vitest.config.ts` with `globals: true` and Vite 8 `resolve.tsconfigPaths: true`.
- Unit tests live alongside source files as `*.spec.ts` (excluded from production builds by each app's `tsconfig.build.json`).
- **Database tests use PGlite:** `createTestDb()` from `@repo/db/testing` runs the real migrations against an in-memory Postgres (WebAssembly), so they need no Docker. Call `reset()` between tests and `close()` at the end.
- **Workflow tests** (`apps/worker/src/workflows/*.spec.ts`) run on Temporal's time-skipping test server (`TestWorkflowEnvironment.createTimeSkipping()`) with mocked activities, so retries and backoff finish instantly. The SDK downloads the test server binary on first run.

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
- **Temporal:** the jobs tests need the Temporal dev server from `docker compose up` (`localhost:7233`). The suite's API and worker use their own task queue, `media-processing-e2e` (override with `E2E_TEMPORAL_TASK_QUEUE`), so a dev worker on `media-processing` never picks up e2e jobs, and the e2e worker never touches dev jobs. The worker has no HTTP port, so Playwright waits for its `Polling task queue` log line before starting the tests.
- **Global setup (`apps/e2e/setup/global-setup.ts`):** creates `app_db_test` if missing and applies migrations with `runMigrations()` from `@repo/db`.
- **Database Fixture (`apps/e2e/fixtures/db.fixture.ts`):** Extends `@playwright/test` with `db` and `resetDb` fixtures using `createDb()` from `@repo/db`. Each test resets `todos` and `jobs` via `TRUNCATE TABLE todos, jobs RESTART IDENTITY CASCADE` for deterministic runs.
- **Contract Assertions:** API tests parse responses with Zod schemas imported from `@repo/contracts` (`TodoResponseSchema`, `JobListResponseSchema`, etc.).
- **Waiting for workflows:** jobs finish asynchronously. API tests poll `GET /jobs` with `expect.poll`, and page tests rely on the page's own polling with a longer `toHaveText` timeout (a failing job retries for several seconds before it is marked failed).

### Running E2E Tests Locally

1. Ensure PostgreSQL and Temporal are running and healthy (the suite creates and migrates its own database):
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
