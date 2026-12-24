# Architecture

## Monorepo Topology

All workspaces use ESM (`"type": "module"`) and link internal packages via pnpm's `workspace:*` protocol.

```text
.
├── apps/
│   ├── api/                 # @repo/api — NestJS 12 REST API with JWT auth (plain tsc 7 build + Vitest 4)
│   ├── web/                 # @repo/web — TanStack Start SPA (Vite 8, React 19, Tailwind v4, Devtools, Query, Form)
│   ├── worker/              # @repo/worker — NestJS 12 app context hosting the Temporal worker (no HTTP)
│   └── e2e/                 # @repo/e2e — Playwright E2E & contract tests
├── packages/
│   ├── contracts/           # @repo/contracts — Zod v4 schemas & inferred TS types
│   ├── db/                  # @repo/db — Drizzle ORM schema, client, migrations
│   └── typescript-config/   # @repo/typescript-config — Shared tsconfig presets
├── infra/                   # @repo/infra — AWS CDK app, one stack per stage (dev, e2e, staging)
├── docs/                    # Running the project: setup, testing, conventions
├── concepts/                # The ideas behind it: domain, data flows, tradeoffs
├── openspec/                # Specs and the record of every change
├── test-fixtures/media/     # Tiny generated media files for worker tests and e2e
├── docker-compose.yml       # Local PostgreSQL 16 + Temporal dev server
├── pnpm-workspace.yaml      # pnpm workspace & native addon build allowlist
└── turbo.json               # Turborepo task pipeline
```

## Dependency Boundaries

```mermaid
flowchart TD
  web["@repo/web (TanStack Start)"] --> contracts["@repo/contracts (Zod v4)"]
  api["@repo/api (NestJS 12)"] --> contracts
  api --> db["@repo/db (Drizzle + Postgres)"]
  worker["@repo/worker (NestJS 12 + Temporal)"] --> contracts
  worker --> db
  e2e["@repo/e2e (Playwright)"] --> contracts
  e2e --> db
  db --> contracts
```

### Strict Rules

1. **`@repo/contracts` has zero framework or database dependencies** — only `zod` v4. All timestamps crossing the API boundary are serialized ISO 8601 strings (`z.iso.datetime()`).
2. **`@repo/web` MUST ONLY import `@repo/contracts`** — never `@repo/db` or Node/server-only packages.
3. **`@repo/api`, `@repo/worker` and `@repo/e2e`** may import both `@repo/contracts` and `@repo/db`.
4. **Explicit `.js` extensions on relative imports** are required in all `NodeNext` workspaces (`packages/contracts`, `packages/db`, `apps/api`, `apps/worker`, `apps/e2e`).
5. **Temporal workflow code (`apps/worker/src/workflows/`) imports only `@temporalio/workflow`, type-only imports and Zod-free modules from `@repo/contracts`.** See [`workflows/`](../apps/worker/src/workflows/README.md).
6. **External services sit behind interfaces** bound to a DI token, never used directly. See [External services](#external-services).

## Where each feature is explained

This page covers what the whole repository shares. Each feature has a README next to its code:

| Feature                                            | README                                                                                                                        |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Sign-in, tokens, rate limits                       | [`apps/api/src/auth`](../apps/api/src/auth/README.md), [`apps/web/src/auth`](../apps/web/src/auth/README.md)                  |
| Uploading, and turning an upload into a job        | [`uploads`](../apps/api/src/uploads/README.md), [`ingestion`](../apps/api/src/ingestion/README.md)                            |
| Upload events that kept failing                    | [`set-aside-events`](../apps/api/src/set-aside-events/README.md)                                                              |
| The step graph, retries and the review gate        | [`workflows`](../apps/worker/src/workflows/README.md)                                                                         |
| The work in each step, and recording it            | [`activities`](../apps/worker/src/activities/README.md), [`steps`](../apps/worker/src/steps/README.md)                        |
| FFmpeg and ffprobe                                 | [`transcode`](../apps/worker/src/transcode/README.md)                                                                         |
| Captions                                           | [`transcribe`](../apps/worker/src/transcribe/README.md)                                                                       |
| Jobs whose run ended from outside                  | [`reconcile`](../apps/worker/src/reconcile/README.md)                                                                         |
| Job detail, signed links, HLS playlists, reviewing | [`apps/api/src/jobs`](../apps/api/src/jobs/README.md), [the job page](../apps/web/src/pages/_signed-in/jobs/$jobId/README.md) |
| Live updates                                       | [`job-events`](../apps/api/src/job-events/README.md), [the jobs page](../apps/web/src/pages/_signed-in/jobs/README.md)        |
| Schema, migrations, notifications                  | [`packages/db`](../packages/db/README.md)                                                                                     |
| AWS stages, roles, staging                         | [`infra`](../infra/README.md)                                                                                                 |

## External services

Every external service is an interface bound to a DI token. Services and activities depend on the interface only:

| Interface                                                         | App    | Implementation                | In unit tests                                      |
| ----------------------------------------------------------------- | ------ | ----------------------------- | -------------------------------------------------- |
| `UploadStorage` (sign uploads, HEAD finished ones)                | api    | `S3UploadStorage`             | fake, or `S3Client` with stubbed `send`            |
| `OutputStorage` (sign output links, read playlists)               | api    | `S3OutputStorage`             | fake, or `S3Client` with stubbed `send`            |
| `SetAsideEventQueue` (list and redrive set-aside events)          | api    | `SqsSetAsideEventQueue`       | fake, or `SQSClient` with stubbed `send`           |
| `UploadEventSource` (deliver upload events)                       | api    | `SqsUploadEventSource`        | fake                                               |
| `MediaStorage` (promote a source, signed read URL, store outputs) | worker | `S3MediaStorage`              | `S3Client` with stubbed `send`                     |
| `MediaProbe` (read media metadata)                                | worker | `FfprobeMediaProbe`           | recorded JSON, real ffprobe on a local HTTP server |
| `MediaTranscoder` (thumbnail, preview, HLS rendition)             | worker | `FfmpegMediaTranscoder`       | fake, real ffmpeg on a local HTTP server           |
| `SpeechTranscriber` (start, describe and delete a transcription)  | worker | `TranscribeSpeechTranscriber` | fake, or `TranscribeClient` with stubbed `send`    |

## Startup and shutdown

Nest calls every `onModuleDestroy` hook before any `onApplicationShutdown` hook. Long-running work (the SQS consumer) stops in `onModuleDestroy`, and connections (Postgres, Temporal, AWS clients) close in `onApplicationShutdown`, so in-flight work never loses its connections.

- **The worker checks its tools before it polls.** It exits at startup if `ffprobe` or `ffmpeg` is missing, or if the Temporal namespace lacks a job search attribute, and names what is missing.
- **Nest owns signal handling.** The Temporal SDK's own signal handlers are off, so a `SIGTERM` drains the workers first and closes connections after.

## TypeScript Configuration Presets

Shared in `packages/typescript-config`:

- **`base.json`**: Enables `strict: true`, `noUncheckedIndexedAccess: true`, `isolatedModules: true`, `target: "ES2022"`.
- **`node.json`**: Extends `base.json` with `module: "NodeNext"`, `moduleResolution: "NodeNext"`, `declaration: true`, `declarationMap: true`, `sourceMap: true`. Used by `packages/contracts`, `packages/db`, `apps/api` and `apps/worker` (both plus `experimentalDecorators` and `emitDecoratorMetadata`), and `apps/e2e`.
- **`react-app.json`**: Extends `base.json` with `module: "ESNext"`, `moduleResolution: "Bundler"`, `jsx: "react-jsx"`, `noEmit: true`. Used by `apps/web`.

The workspace uses **TypeScript 7** (the native `tsc`). Since TypeScript 6, `@types/*` packages are no longer included automatically, so each workspace lists the globals it needs in `compilerOptions.types` (e.g. `["node"]`). Presets leave `types` unset so `@repo/contracts` stays environment-agnostic.

### API and worker build (no Nest CLI)

`apps/api` and `apps/worker` build with plain `tsc` rather than `@nestjs/cli`, because the Nest CLI depends on the TypeScript JavaScript API, which TypeScript 7 no longer ships.

- `build`: cleans `dist/`, then `tsc -p tsconfig.build.json`.
- `dev`: compiles once into `dist-dev/`, then runs `tsc --watch` and `node --watch dist-dev/main.js` in parallel. A source edit recompiles incrementally and restarts the server. Dev uses its own output folder so running `build` (which deletes `dist/`) never pulls files out from under a running dev server.
- `start`: `node dist/main.js`.

### Container images (`apps/api/Dockerfile`, `apps/worker/Dockerfile`)

The API and worker also build as container images, which staging runs. Both Dockerfiles build from the repository root in two stages:

- **build:** install the whole workspace from the lockfile, `turbo build` the app and the packages it uses, then `pnpm deploy --prod` the one app. That copies `@repo/db` (with its SQL migrations) and `@repo/contracts` in as real folders, with production dependencies only. Each package's `files` field says what gets copied (`dist`, plus `drizzle` for `@repo/db`).
- **runtime:** `node` on Debian slim (Alpine can't run Temporal's native module), the deployed app, `tini` as PID 1 so `SIGTERM` reaches Node and stray `ffmpeg` processes are reaped, running as the non-root `node` user. The worker image adds FFmpeg from Debian's packages.

The API image also carries the one-off migration command, `node dist/migrate.js` (`src/migrate.ts`). The API process itself never migrates on startup: several API instances would race to apply them. Locally a compose `migrate` service runs it first; in staging a `migrate` container runs first in the API task (see [`infra`](../infra/README.md#migrating-before-serving)). `docker-compose.yml` runs the images locally under the `apps` profile; see [Running Locally](./running-locally.md).

### Web app (SPA mode)

`apps/web` runs TanStack Start in SPA mode (`spa.enabled` in `apps/web/vite.config.ts`). Nothing is rendered on the server:

- `build` prerenders one HTML shell (the root layout with an empty page area) to `dist/client/index.html`; the router renders pages in the browser.
- Deploy `dist/client` to any static host, with a fallback that serves `index.html` for unknown paths.
- The browser calls the API at `VITE_API_URL`. Locally that's another origin (`http://localhost:3001`), so `CORS_ORIGIN` on the API must match the web origin. It may also be relative (`/api`, as in staging): `lib/config.ts` resolves it against the page's origin.
- Don't use `process.env`, route `loader`s that expect server data, or server functions in `apps/web`: there is no server at runtime.

## Turborepo Task Pipeline

Defined in `turbo.json`:

- `build`, `typecheck`, `dev`, and `test:e2e` all declare `"dependsOn": ["^build"]`.
- This guarantees `@repo/contracts` compiles to `dist/` before `@repo/db`, and both compile before `@repo/api`, `@repo/worker`, `@repo/web`, and `@repo/e2e` run.

## Contract-First Validation Flow

1. **Define once** in `@repo/contracts` (e.g. `packages/contracts/src/jobs.ts`).
2. **Backend validation & serialization (`@repo/api`)**:
   - NestJS 12's built-in `StandardSchemaValidationPipe` and `StandardSchemaSerializerInterceptor` are registered globally in `AppModule`; Zod 4 schemas are Standard Schemas, so no adapter library is needed.
   - Handlers pass the contract schema to `@Body({ schema })` / `@Query({ schema })` and declare `@SerializeOptions({ schema })`, which strips undeclared fields and rejects a response that breaks its contract (500).
   - A failed request schema throws a `BadRequestException` with one `path: message` per issue; `AllExceptionsFilter` joins them with `; ` into the `ApiErrorResponse` `message`.
3. **Frontend validation & typed HTTP (`@repo/web`)**:
   - `src/api/client.ts` exports one shared `ky` instance whose error hook surfaces the API's error `message`. Each `src/api/<entity>.ts` module parses responses against `@repo/contracts` schemas; request bodies are typed by the contracts and validated by the API.
   - TanStack Form consumes Zod v4 schemas directly via Standard Schema validation.
4. **E2E verification (`@repo/e2e`)**:
   - Playwright tests parse API responses directly with `@repo/contracts` schemas to catch contract drift.
