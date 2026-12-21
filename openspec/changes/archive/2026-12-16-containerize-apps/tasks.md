# Tasks

No contracts, database schema or web changes: this change adds packaging around the existing API and worker.

## 1. Packaging groundwork

- [x] 1.1 Add `files` fields so `pnpm deploy` packs the build output (design D2): `@repo/db` (`dist`, `drizzle`), `@repo/contracts` (`dist`), `@repo/api` and `@repo/worker` (`dist`). Confirm `pnpm dev`, `pnpm turbo test` and the e2e setup's `runMigrations()` are unaffected.
- [x] 1.2 Add the root `.dockerignore` (D3): dependencies, build output, every `.env`/`.env.*` except `.env.example`, git data, test fixtures, CDK output, logs, coverage and docs folders.
- [x] 1.3 Check which form `pnpm deploy` accepts without changing the local install: `--config.inject-workspace-packages=true` or `--legacy` (D2). Record the one used in design.md D2.

## 2. Migration command

- [x] 2.1 Add `apps/api/src/migrate.ts` (entry point) and `migrate-database.ts` (logic) (D6): check `DATABASE_URL` with a small Zod schema, call `runMigrations()`, log the duration, exit 0 on success and 1 on error. The entry point only sets `process.exitCode`. Silence Postgres NOTICE output in `runMigrations()`.
- [x] 2.2 Unit test `migrateDatabase()` (`migrate-database.spec.ts`) with a fake `apply`: success returns 0, a failure returns 1, and a missing or invalid `DATABASE_URL` returns 1 without connecting. Run the built command against the local Postgres: twice gives exit 0 with nothing applied, and an unreachable database gives exit 1.

## 3. Images

- [x] 3.1 Write `apps/api/Dockerfile` (D1, D2, D5): `node:24-trixie-slim` pinned by an `ARG`, a build stage (Corepack pnpm, `pnpm fetch`, offline frozen install with a store cache mount, `turbo build --filter=@repo/api...`, `pnpm deploy --prod`), and a runtime stage with `tini` as entrypoint, `NODE_ENV=production`, the `node` user and `CMD ["node", "dist/main.js"]`.
- [x] 3.2 Build the API image from a clean checkout (`git worktree` or a fresh clone) and inspect it: no `.env` file anywhere, no `typescript`/`vitest`/`oxlint` in `node_modules`, `@repo/db` holds `dist` and `drizzle`, and the process user is not root.
- [x] 3.3 Write `apps/worker/Dockerfile` the same way, adding `ffmpeg` from Debian's packages to the runtime stage (D4).
- [x] 3.4 Prove Debian's FFmpeg handles the transcoder's arguments: run the worker's FFmpeg-backed tests (`ffprobe-media-probe`, `ffmpeg-media-transcoder`) in a container from the worker build stage with the same `ffmpeg` package installed. If they fail, switch to a pinned static FFmpeg build (D4 alternative a) and record it in design.md.
- [x] 3.5 Build the worker image from a clean checkout and inspect it like 3.2, plus `ffprobe -version` and `ffmpeg -version` inside it.

## 4. Running the containers locally

- [x] 4.1 Add `migrate`, `api` and `worker` services to `docker-compose.yml` under the `apps` profile (D7): build context at the root with each app's Dockerfile, `env_file` from the app's `.env`, overrides for `DATABASE_URL` and `TEMPORAL_ADDRESS`, `depends_on` with health and completion conditions, the API's `/health` healthcheck, port `3001:3001`, and `stop_grace_period: 60s` on the worker.
- [x] 4.2 Mount the host's AWS config read-only at `/home/node/.aws` from `${AWS_CONFIG_DIR:-~/.aws}` (D8). Check that the path resolves on Windows, and that neither container's environment holds an AWS access key (`docker compose exec <svc> env`).
- [x] 4.3 Check that `docker compose up --wait` without the profile still starts only Postgres and Temporal.
- [x] 4.4 Walk the upload flow with the containers: stop `pnpm dev`'s API and worker, run `docker compose --profile apps up --build`, start only the web app (`pnpm --filter @repo/web dev`), sign in, upload `test-fixtures/media/clip.mp4` and follow the job to `awaiting_review`.
- [x] 4.5 Check clean shutdown: `docker compose stop worker api` shows each app's normal shutdown log and an exit well within the grace period, with no `SIGKILL` (exit 137). Both exit with 143: Nest's shutdown hook runs the app's shutdown, then re-raises `SIGTERM`, which is the expected code for a clean stop and what ECS sees on deploys.
- [x] 4.6 Check failure handling: point `migrate` at a database that doesn't exist and confirm it exits 1 and `api` doesn't start.

## 5. Documentation

- [x] 5.1 `dev/running-locally.md`: a "Running the apps as containers" section covering the `apps` profile, the AWS mount and `AWS_CONFIG_DIR`, the one-port rule with `pnpm dev`, and the migration service. Remove nothing from the `pnpm dev` path.
- [x] 5.2 `dev/architecture.md`: how the apps are packaged (two images, the migration command, FFmpeg in the worker image) and where that leads (the staging sketch in design.md).

## 6. Verification

- [x] 6.1 Run the verification commands from AGENTS.md at the repository root: `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check`, `pnpm turbo test`.
- [x] 6.2 Run the e2e suite against the `e2e` stage, to show the `files` fields and the new migration entry point change nothing for it (deploy the stage first, destroy it afterwards).
- [x] 6.3 `openspec validate containerize-apps --strict`.

## Workflow follow-up

- Archive this change once verified, syncing `container-images` (new) and the `aws-environments` delta into `openspec/specs/`.
- Next change: the short-lived staging stage (ECS Fargate, Temporal Cloud, Aurora Serverless v2, one CloudFront distribution for the web app and `/api/*`), deployed with `cdk deploy`. CI/CD after that.
