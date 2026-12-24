# Adding a Feature (Vertical Slice Guide)

Build each feature as a vertical slice: contracts, database, API, web app, e2e tests. The **jobs** feature (list jobs, jobs page) and the **uploads** feature (request an upload, upload form) are the reference implementations.

## Step 1: Define Contracts (`packages/contracts`)

1. Create `packages/contracts/src/<entity>.ts` with Zod v4 schemas and inferred types (use `z.uuid()`, `z.iso.datetime()` for timestamps).
   - Reference: `packages/contracts/src/jobs.ts` (responses) and `packages/contracts/src/uploads.ts` (a validated request).
2. Export it from `packages/contracts/src/index.ts` (using `.js` extension) and add a subpath entry in `packages/contracts/package.json` under `exports`.
3. Test request schemas that carry rules (limits, allowed values) next to them.
   - Reference: `packages/contracts/src/uploads.spec.ts`

## Step 2: Add Database Table & Migration (`packages/db`)

1. Define the table in `packages/db/src/schema.ts` and import any shared enum/union types from `@repo/contracts` via `.$type<...>()`.
2. Export any newly needed `drizzle-orm` helpers from `packages/db/src/index.ts`, and add the table to the truncate list in `packages/db/src/testing.ts`.
3. Generate and apply the SQL migration:
   ```bash
   pnpm db:generate
   pnpm db:migrate
   ```

## Step 3: Implement NestJS Module (`apps/api`)

1. Create `<entity>.service.ts` injecting `@Inject(DRIZZLE_DB) private readonly db: Database` and serializing `Date` columns with `.toISOString()`. The service runs its own Drizzle queries; add a `<entity>.repository.ts` only when another service needs the same query or write (see "Data access" in `AGENTS.md`).
2. Create `<entity>.controller.ts`. Give each `@Body`/`@Query` its contract schema (`@Body({ schema: CreateUploadRequestSchema }) body: CreateUploadRequest`) and each handler that returns JSON `@SerializeOptions({ schema: ... })`, typing it with the contract's inferred types. There are no DTO classes; `src/common/schemas-declared.spec.ts` fails if a `@Body`/`@Query` has no schema.
3. Register `<Entity>Module` in `apps/api/src/app.module.ts`.
4. Unit-test the service against PGlite (`createTestDb()` from `@repo/db/testing`), with a `<entity>.factory.ts` for test data.
   - Reference: `apps/api/src/jobs/` (service, controller, factory and spec) and `apps/api/src/uploads/`.

> **Reminder:** Always use `.js` extensions on relative imports in `apps/api`, and avoid `import type` for classes injected via NestJS constructor DI.

## Step 4: Build Frontend Data Layer & UI (`apps/web`)

1. Create `apps/web/src/api/<entity>.ts`:
   - Call the shared ky instance (`api` from `./client`) and parse each response with its `@repo/contracts` schema (e.g. `JobListResponseSchema.parse(await api.get('jobs').json())`).
   - Define a query key factory (e.g. `jobKeys`) and `queryOptions(...)` helper for TanStack Query.
   - Reference: `apps/web/src/api/jobs.ts`
2. Create the page folder `apps/web/src/pages/_signed-in/<entity>/` (signed-in users only; the pathless `_signed-in` layout sends others to sign in):
   - `index.tsx` holds the route (`createFileRoute('/_signed-in/<entity>/')`, served at `/<entity>`) and the page component.
   - Components used only by this page go in `pages/<entity>/components/`, and other page-only code in `hooks/` or `lib/`. The route generator skips those three folder names.
   - Use `useQuery` / `useMutation` + `queryClient.invalidateQueries(...)` for server state.
   - Use `useForm` from `@tanstack/react-form` with Zod v4 Standard Schema validation (`validators: { onSubmit: ... }`) for forms with several fields.
   - Build UI from shadcn primitives in `~/components/ui` (add more with `pnpm dlx shadcn@latest add <name>` from `apps/web`, then `pnpm format`).
   - Reference: `apps/web/src/pages/_signed-in/jobs/` (the page, its `components/` and `lib/`).
3. Components shared by more than one page go in `apps/web/src/components/`. Add a nav link in `components/layouts/app-layout.tsx`.

## Step 5: Add Playwright E2E Tests (`apps/e2e`)

1. If you added new tables, include them in the `TRUNCATE TABLE ...` statement in `apps/e2e/fixtures/db.fixture.ts`.
2. Add `apps/e2e/tests/<entity>.spec.ts` covering both the browser user flow and API contract validation with `@repo/contracts`.
   - Reference: `apps/e2e/tests/jobs.spec.ts` (page flows) and `apps/e2e/tests/uploads.spec.ts` (API contracts).

## Step 6: Write the Feature README

A main feature folder gets a `README.md` of 30 to 100 lines next to its code: files, data flow, key code, what isn't obvious, and something to try. Start from [`uploads`](../apps/api/src/uploads/README.md).

- Put a ``From `file.ts`:`` line right above each snippet, and a `// ...` line where you leave lines out. `pnpm docs:check` fails when a snippet no longer matches its file.
- Source snippets belong only in these READMEs. `docs/` holds commands and `concepts/` holds ideas; link to the README from there.

## Step 7: Verify

```bash
pnpm turbo build
pnpm turbo typecheck
pnpm turbo lint
pnpm turbo format:check
pnpm turbo test
pnpm turbo docs:check
pnpm test:e2e
```
