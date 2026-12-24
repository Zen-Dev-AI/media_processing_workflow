# AGENTS.md

Guidelines for coding agents and contributors working in this monorepo.

## Workspace Layout

- `packages/typescript-config` (`@repo/typescript-config`): Shared `base.json`, `node.json`, and `react-app.json`.
- `packages/contracts` (`@repo/contracts`): Zod v4 schemas and inferred TypeScript types only. Zero DB or framework dependencies.
- `packages/db` (`@repo/db`): Drizzle ORM schema, client factory, SQL migrations, and `runMigrations()`.
- `apps/api` (`@repo/api`): NestJS 12 REST API (`nestjs-pino`, `helmet`, Vitest 4).
- `apps/worker` (`@repo/worker`): NestJS 12 application context (no HTTP) hosting the Temporal workers, workflows and activities.
- `apps/web` (`@repo/web`): TanStack Start (Vite 8, React 19, TanStack Router, TanStack Query, TanStack Form, Tailwind CSS v4, `ky`).
- `apps/e2e` (`@repo/e2e`): Playwright E2E and API contract test suite.
- `infra` (`@repo/infra`): AWS CDK app. `bin/` entry, `lib/` constructs and stacks, `test/` assertion tests (the one workspace whose tests are not co-located).

## Strict Architectural Rules

1. **ESM everywhere:** All workspaces use `"type": "module"`.
2. **`.js` extensions in `NodeNext`:** Always use `.js` extensions on relative imports in `packages/contracts`, `packages/db`, `apps/api`, `apps/worker`, and `apps/e2e`.
3. **Dependency boundaries:**
   - `apps/web` MUST ONLY import `@repo/contracts` — never `@repo/db` or server-only packages.
   - `packages/contracts` MUST NOT import Drizzle, NestJS, or React.
4. **Contract-first validation:**
   - Define request/response/error schemas in `@repo/contracts` using Zod v4 (`z.uuid()`, `z.iso.datetime()`).
   - In `apps/api`, pass the schema to the parameter decorator (`@Body({ schema: CreateUploadRequestSchema }) body: CreateUploadRequest`, likewise `@Query`/`@Param`) and declare the response with `@SerializeOptions({ schema: ... })`. The global `StandardSchemaValidationPipe` and `StandardSchemaSerializerInterceptor` (both from `@nestjs/common`) apply them; a `@Body`/`@Query` without a schema is not validated, and `common/schemas-declared.spec.ts` fails on one.
   - In `apps/web`, put API calls in `src/api/<entity>.ts` using the shared ky instance from `src/api/client.ts`, and parse every response with its `@repo/contracts` schema.
5. **NestJS DI & Testing:**
   - Do NOT use `import type` for classes injected in NestJS constructors (`emitDecoratorMetadata` needs the runtime class reference).
   - Co-locate unit tests (`*.spec.ts`) and test data factories (`*.factory.ts`) inside each feature folder (both are excluded from `dist/` by `tsconfig.build.json`).
6. **Data access:**
   - Queries stay in the code that uses them: the service in `apps/api`, the activity class in `apps/worker`. Do NOT add a repository that only forwards one call per method: Drizzle is already a typed query API.
   - Extract a `<feature>.repository.ts` (an `@Injectable()` in the feature folder) only when more than one service or activity needs the same query or write, or when a service or activity also coordinates other systems (Temporal, S3, SQS) and moving its SQL out makes that flow readable.
   - A write with rules (status guards) has one owner. Never copy a guarded write. A write needed by both `apps/api` and `apps/worker` goes in a shared package, not in a repository in one app.
   - Test SQL against PGlite with the real migrations (`@repo/db/testing`): the guards, the notify trigger and the constraints are the logic. Do NOT mock Drizzle or a repository to test SQL.
7. **TypeScript 7 toolchain:**
   - `apps/api` builds with plain `tsc`. Do NOT add `@nestjs/cli` or `nest build`/`nest start`: the Nest CLI needs the TypeScript JS API, which TypeScript 7 does not ship.
   - `@types/*` are not auto-included. When a workspace needs Node (or other) globals, add them to that workspace's `compilerOptions.types`, not to the shared presets.
8. **Web app layout (`apps/web/src`):**
   - The app runs TanStack Start in SPA mode (no SSR, no server functions). Read config from `import.meta.env.VITE_*` via `lib/config.ts`, never `process.env`.
   - `router.tsx` is the only file at the `src` root (the TanStack Start entry). Everything else lives in a folder.
   - `api/`: API calls and query options. `lib/`: `config.ts` (env/config), `utils.ts` (`cn`), `helpers.ts` (reusable helpers).
   - `pages/`: file-based routes, one folder per page (`pages/sign-in/index.tsx`). Pages for signed-in users go under the pathless `pages/_signed-in/` layout (`pages/_signed-in/jobs/index.tsx` is `/jobs`), whose `beforeLoad` sends signed-out visitors to sign in. A path parameter is a `$name` folder (`pages/_signed-in/jobs/$jobId/index.tsx` is `/jobs/:jobId`). Page-only code goes in that page's `components/`, `hooks/` or `lib/`, which the route generator ignores; a nested page may also use its parent page's (the job page uses `jobs/components/job-status-badge.tsx`). Unit tests for page code are `*.spec.ts` files next to it in `lib/`.
   - `auth/`: the in-memory session (`session.ts`) and the sign-in redirect check. API calls that need a signed-in user use `api` from `src/api/client.ts`, which adds the bearer token and refreshes it on 401.
   - `components/`: components shared across pages. `components/ui/` holds shadcn primitives and `components/layouts/` the app shell.
   - `styles/globals.css` holds Tailwind and the shadcn theme; `generated/routeTree.gen.ts` is generated, never edit it.

## Verification Commands

Run from the repository root before finishing any change:

```bash
pnpm turbo build
pnpm turbo typecheck
pnpm turbo lint
pnpm turbo format:check
pnpm turbo test
pnpm turbo docs:check
```

`docs:check` fails when a snippet in a feature README no longer matches its source file, or when a doc link or path leads nowhere. Update the README together with the code. Commands go in `docs/`, ideas in `concepts/`, and source snippets only in the feature READMEs (see `docs/adding-a-feature.md`).

For schema changes:

```bash
pnpm db:generate
pnpm db:migrate
```
