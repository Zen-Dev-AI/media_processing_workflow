# Adding a Feature (Vertical Slice Guide)

Use the **Todos CRUD** implementation as a reference template whenever you add a new domain entity.

## Step 1: Define Contracts (`packages/contracts`)

1. Create `packages/contracts/src/<entity>.ts` with Zod v4 schemas and inferred types (use `z.uuid()`, `z.iso.datetime()` for timestamps).
   - Reference: `packages/contracts/src/todos.ts`
2. Export it from `packages/contracts/src/index.ts` (using `.js` extension) and add a subpath entry in `packages/contracts/package.json` under `exports`.

## Step 2: Add Database Table & Migration (`packages/db`)

1. Define the table in `packages/db/src/schema.ts` and import any shared enum/union types from `@repo/contracts` via `.$type<...>()`.
2. Export any newly needed `drizzle-orm` helpers from `packages/db/src/index.ts`.
3. Generate and apply the SQL migration:
   ```bash
   pnpm db:generate
   pnpm db:migrate
   ```

## Step 3: Implement NestJS Module (`apps/api`)

1. Create `apps/api/src/<entity>/dto/<entity>.dto.ts` wrapping your `@repo/contracts` schemas with `createZodDto()`.
2. Create `<entity>.service.ts` injecting `@Inject(DRIZZLE_DB) private readonly db: Database` and serializing `Date` columns with `.toISOString()`.
3. Create `<entity>.controller.ts` with `@ZodSerializerDto(...)` on each handler.
4. Register `<Entity>Module` in `apps/api/src/app.module.ts`.
   - Reference: `apps/api/src/todos/`

> **Reminder:** Always use `.js` extensions on relative imports in `apps/api`, and avoid `import type` for classes injected via NestJS constructor DI.

## Step 4: Build Frontend Data Layer & UI (`apps/web`)

1. Create `apps/web/src/api/<entity>.ts`:
   - Call the shared ky instance (`api` from `./client`) and parse each response with its `@repo/contracts` schema (e.g. `TodoResponseSchema.parse(await api.get('todos').json())`).
   - Define a query key factory (e.g. `todoKeys`) and `queryOptions(...)` helper for TanStack Query.
   - Reference: `apps/web/src/api/todos.ts`
2. Create the page folder `apps/web/src/pages/<entity>/`:
   - `index.tsx` holds the route (`createFileRoute('/<entity>/')`) and the page component.
   - Components used only by this page go in `pages/<entity>/components/`, and other page-only code in `hooks/` or `lib/`. The route generator skips those three folder names.
   - Use `useQuery` / `useMutation` + `queryClient.invalidateQueries(...)` for server state.
   - Use `useForm` from `@tanstack/react-form` with Zod v4 Standard Schema validation (`validators: { onSubmit: ... }`) for create/edit forms.
   - Build UI from shadcn primitives in `~/components/ui` (add more with `pnpm dlx shadcn@latest add <name>` from `apps/web`, then `pnpm format`).
   - Reference: `apps/web/src/pages/todos/`
3. Components shared by more than one page go in `apps/web/src/components/`. Add a nav link in `components/layouts/app-layout.tsx`.

## Step 5: Add Playwright E2E Tests (`apps/e2e`)

1. If you added new tables, include them in the `TRUNCATE TABLE ...` statement in `apps/e2e/fixtures/db.fixture.ts`.
2. Add `apps/e2e/tests/<entity>.spec.ts` covering both the browser user flow and API contract validation with `@repo/contracts`.
   - Reference: `apps/e2e/tests/todos.spec.ts`

## Step 6: Verify

```bash
pnpm turbo build
pnpm turbo typecheck
pnpm test:e2e
```
