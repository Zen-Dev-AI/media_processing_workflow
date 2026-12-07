# Architecture

## Monorepo Topology

All workspaces use ESM (`"type": "module"`) and link internal packages via pnpm's `workspace:*` protocol.

```text
.
├── apps/
│   ├── api/                 # @repo/api — NestJS 12 REST API (plain tsc 7 build + Vitest 4)
│   ├── web/                 # @repo/web — TanStack Start SPA (Vite 8, React 19, Tailwind v4, Devtools, Query, Form)
│   └── e2e/                 # @repo/e2e — Playwright E2E & contract tests
├── packages/
│   ├── contracts/           # @repo/contracts — Zod v4 schemas & inferred TS types
│   ├── db/                  # @repo/db — Drizzle ORM schema, client, migrations
│   └── typescript-config/   # @repo/typescript-config — Shared tsconfig presets
├── docs/                    # Project documentation
├── docker-compose.yml       # Local PostgreSQL 16
├── pnpm-workspace.yaml      # pnpm workspace & native addon build allowlist
└── turbo.json               # Turborepo task pipeline
```

## Dependency Boundaries

```mermaid
flowchart TD
  web["@repo/web (TanStack Start)"] --> contracts["@repo/contracts (Zod v4)"]
  api["@repo/api (NestJS 12)"] --> contracts
  api --> db["@repo/db (Drizzle + Postgres)"]
  e2e["@repo/e2e (Playwright)"] --> contracts
  e2e --> db
  db --> contracts
```

### Strict Rules

1. **`@repo/contracts` has zero framework or database dependencies** — only `zod` v4. All timestamps crossing the API boundary are serialized ISO 8601 strings (`z.iso.datetime()`).
2. **`@repo/web` MUST ONLY import `@repo/contracts`** — never `@repo/db` or Node/server-only packages.
3. **`@repo/api` and `@repo/e2e`** may import both `@repo/contracts` and `@repo/db`.
4. **Explicit `.js` extensions on relative imports** are required in all `NodeNext` workspaces (`packages/contracts`, `packages/db`, `apps/api`, `apps/e2e`).

## TypeScript Configuration Presets

Shared in `packages/typescript-config`:

- **`base.json`**: Enables `strict: true`, `noUncheckedIndexedAccess: true`, `isolatedModules: true`, `target: "ES2022"`.
- **`node.json`**: Extends `base.json` with `module: "NodeNext"`, `moduleResolution: "NodeNext"`, `declaration: true`, `declarationMap: true`, `sourceMap: true`. Used by `packages/contracts`, `packages/db`, `apps/api` (plus `experimentalDecorators` and `emitDecoratorMetadata`), and `apps/e2e`.
- **`react-app.json`**: Extends `base.json` with `module: "ESNext"`, `moduleResolution: "Bundler"`, `jsx: "react-jsx"`, `noEmit: true`. Used by `apps/web`.

The workspace uses **TypeScript 7** (the native `tsc`). Since TypeScript 6, `@types/*` packages are no longer included automatically, so each workspace lists the globals it needs in `compilerOptions.types` (e.g. `["node"]`). Presets leave `types` unset so `@repo/contracts` stays environment-agnostic.

### API build (no Nest CLI)

`apps/api` builds with plain `tsc` rather than `@nestjs/cli`, because the Nest CLI depends on the TypeScript JavaScript API, which TypeScript 7 no longer ships.

- `build`: cleans `dist/`, then `tsc -p tsconfig.build.json`.
- `dev`: compiles once into `dist-dev/`, then runs `tsc --watch` and `node --watch dist-dev/main.js` in parallel. A source edit recompiles incrementally and restarts the server. Dev uses its own output folder so running `build` (which deletes `dist/`) never pulls files out from under a running dev server.
- `start`: `node dist/main.js`.

### Web app (SPA mode)

`apps/web` runs TanStack Start in SPA mode (`spa.enabled` in `apps/web/vite.config.ts`). Nothing is rendered on the server:

- `build` prerenders one HTML shell (the root layout with an empty page area) to `dist/client/index.html`; the router renders pages in the browser.
- Deploy `dist/client` to any static host, with a fallback that serves `index.html` for unknown paths.
- The browser calls the API directly at `VITE_API_URL`, so `CORS_ORIGIN` on the API must match the web origin.
- Don't use `process.env`, route `loader`s that expect server data, or server functions in `apps/web`: there is no server at runtime.

## Turborepo Task Pipeline

Defined in `turbo.json`:

- `build`, `typecheck`, `dev`, and `test:e2e` all declare `"dependsOn": ["^build"]`.
- This guarantees `@repo/contracts` compiles to `dist/` before `@repo/db`, and both compile before `@repo/api`, `@repo/web`, and `@repo/e2e` run.

## Contract-First Validation Flow

1. **Define once** in `@repo/contracts` (e.g. `packages/contracts/src/todos.ts`).
2. **Backend validation & serialization (`@repo/api`)**:
   - Wrap schemas using `createZodDto()` from `nestjs-zod`.
   - `ZodValidationPipe` and `ZodSerializerInterceptor` are registered globally in `AppModule`.
   - Route handlers decorated with `@ZodSerializerDto(...)` enforce response shapes at runtime.
3. **Frontend validation & typed HTTP (`@repo/web`)**:
   - `src/api/client.ts` exports one shared `ky` instance whose error hook surfaces the API's error `message`. Each `src/api/<entity>.ts` module parses responses against `@repo/contracts` schemas; request bodies are typed by the contracts and validated by the API.
   - TanStack Form consumes Zod v4 schemas directly via Standard Schema validation.
4. **E2E verification (`@repo/e2e`)**:
   - Playwright tests parse API responses directly with `@repo/contracts` schemas to catch contract drift.
