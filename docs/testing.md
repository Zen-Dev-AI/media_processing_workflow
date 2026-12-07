# Testing

This monorepo combines **Vitest 4** for fast unit tests and **Playwright** for end-to-end browser and API contract tests.

## Unit Tests (`Vitest`)

- Configured in `apps/api/vitest.config.ts` with `globals: true` and Vite 8 `resolve.tsconfigPaths: true`.
- Unit tests live alongside source files as `*.spec.ts` (excluded from production builds by `apps/api/tsconfig.build.json`).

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

- **Isolated from dev:** settings live in `apps/e2e/setup/env.ts`. The suite uses its own database (`app_db_test`, override with `E2E_DATABASE_URL`; the name must end in `_test`) and starts its own servers: `@repo/api` on `http://localhost:3101` and `@repo/web` on `http://localhost:3100`. It never reuses running servers, so it is safe to run while `pnpm dev` is up.
- **Global setup (`apps/e2e/setup/global-setup.ts`):** creates `app_db_test` if missing and applies migrations with `runMigrations()` from `@repo/db`.
- **Database Fixture (`apps/e2e/fixtures/db.fixture.ts`):** Extends `@playwright/test` with `db` and `resetDb` fixtures using `createDb()` from `@repo/db`. Each test resets `todos` via `TRUNCATE TABLE todos RESTART IDENTITY CASCADE` for deterministic runs.
- **Contract Assertions:** API tests parse responses with Zod schemas imported from `@repo/contracts` (`TodoResponseSchema`, `TodoListResponseSchema`, `DeleteTodoResponseSchema`, etc.).

### Running E2E Tests Locally

1. Ensure PostgreSQL is running (the suite creates and migrates its own database):
   ```bash
   docker compose up -d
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
