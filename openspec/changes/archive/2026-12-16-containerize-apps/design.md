# Design

## Context

See proposal.md for why. What shapes the approach:

- **How the apps build today.**
  - `apps/api` and `apps/worker` compile with plain `tsc` (`tsconfig.build.json`, output in `dist/`) and start with `node dist/main.js`. Both call `enableShutdownHooks()`.
  - They import `@repo/db` and `@repo/contracts`, whose `exports` point at `dist/`. The packages must therefore be built before the apps, and turbo's `build` already orders that.
  - `@repo/db`'s `runMigrations()` reads SQL from `packages/db/drizzle`, which it finds relative to its own `dist/`.
- **No `files` fields.** None of the workspace packages has a `files` field in `package.json`. `dist/` is gitignored.
- **Temporal's native module.** `@temporalio/core-bridge` 1.27 ships prebuilt binaries for `x86_64-unknown-linux-gnu` and `aarch64-unknown-linux-gnu` only. There are no musl builds, so Alpine images can't run the worker or the API's Temporal client.
- **FFmpeg.**
  - The worker runs `ffprobe` and `ffmpeg` as child processes, found through `FFPROBE_PATH` and `FFMPEG_PATH`, which default to the names on `PATH`.
  - Today it uses the developer's install (9.1 here).
- **Migrations.** They run only through `drizzle-kit migrate` (`pnpm db:migrate`), and `drizzle-kit` is a dev dependency. The e2e setup already calls `runMigrations()` directly.
- **AWS credentials** (`aws/aws-credentials.ts` in both apps):
  - The source credentials come from the default provider chain, using `AWS_PROFILE` when set. With `AWS_ROLE_ARN` set, the app assumes that role.
  - `pnpm infra:env dev` writes both variables for local use.
  - On ECS, leaving both unset makes the chain use the task role, so the code needs no change there.
- **Toolchain.** Node 24 locally (`engines: >=22`). pnpm 10.33.2 is pinned in `packageManager`.

## Goals / Non-Goals

**Goals:**

- One image per server app, built the same way locally and in the next change's `cdk deploy`.
- Small, safe runtime images: production dependencies only, non-root, no secrets.
- Prove the images against real dependencies (local Postgres and Temporal, the `dev` stage) before staging exists.

**Non-Goals:**

- Fast incremental builds tuned for CI. Layer caching is reasonable, but CI is a later change.
- Multi-architecture images. Fargate will run `linux/amd64` (see Risks).
- Replacing `pnpm dev` with containers for daily development.

## Decisions

### D1. Base image: Node 24 on Debian slim, pinned

- **Choice:** `node:24-trixie-slim` (Debian 13), pinned by minor version through a build `ARG`, for both the build and runtime stages. It matches the local Node major.
- **Why:**
  - The Temporal native module needs glibc.
  - Debian 13's packages provide FFmpeg 7.1 (D4) and `tini` (D5).
- **Alternatives:**
  - (a) Alpine. Smaller, but there's no musl build of the Temporal core bridge, so the worker wouldn't start.
  - (b) Distroless Node. No shell and no package manager, so FFmpeg and `tini` would have to be copied in from elsewhere. Worth revisiting once the images are stable.
  - (c) `node:22`. It meets `engines`, but the code is developed and tested on 24.

### D2. Build: install the workspace, build with turbo, then `pnpm deploy` the one app

Each Dockerfile has two stages, and the build context is the repository root:

1. **build**
   - Enable pnpm through Corepack, at the `packageManager` version.
   - Copy `pnpm-lock.yaml` and `pnpm-workspace.yaml`, then run `pnpm fetch`. This layer only changes when the lockfile does.
   - Copy the source and run `pnpm install --offline --frozen-lockfile`, with a BuildKit cache mount for the pnpm store.
   - Run `pnpm turbo build --filter=@repo/<app>...`, which builds the app and the workspace packages it depends on.
   - Run `pnpm deploy --filter=@repo/<app> --prod /out`.
2. **runtime**
   - Copy `/out` to `/app`. It holds the app's `dist/`, its `package.json` and a `node_modules` with production dependencies only. The workspace packages are copied in as real folders, not symlinks.
   - Set `NODE_ENV=production`.

Two settings make `pnpm deploy` work here:

- **`inject-workspace-packages=true` in `.npmrc`.** pnpm 10's `deploy` requires it, or `--legacy`. It also makes the local install copy workspace packages instead of symlinking them, and `pnpm dev` and the tests rely on symlinked live builds. So the setting is passed only for the deploy step, as `pnpm --filter=@repo/<app> deploy --prod --config.inject-workspace-packages=true /out`. Checked with pnpm 10.33.2: it works, leaves the local install and lockfile untouched, and copies `@repo/db` with `dist` and `drizzle`.
- **`files` fields.** `pnpm deploy` packs each package the way `npm publish` would. Without a `files` field it falls back to `.gitignore`, which excludes `dist/`. So `files` is added to:
  - `@repo/db`: `dist`, `drizzle`;
  - `@repo/contracts`: `dist`;
  - `@repo/api` and `@repo/worker`: `dist`.

  The `files` fields have no other effect, because nothing is published.

**Alternatives:**

- (a) Copy the whole built workspace, including the full `node_modules`, into the runtime image. Simple, but the image would carry TypeScript, Vitest, oxlint and the web app's dependencies, about 1 GB, and it breaks the "no dev tooling" requirement.
- (b) Use `turbo prune --docker` to make a pruned workspace first. It gives better layer caching across apps, but it adds a step and a pinned turbo invocation before install. `pnpm fetch` plus the cache mount gets most of that benefit. Revisit it with CI.
- (c) Bundle each app into one file with esbuild. Nest's decorator metadata, Temporal's native module and the worker's `workflowsPath` (which bundles workflow code at runtime from files on disk) all make bundling fragile.

### D3. `.dockerignore` keeps the context small and secret-free

The ignore list excludes:

- `**/node_modules`, `**/dist`, `**/dist-dev`;
- `**/.env` and `**/.env.*`, keeping `**/.env.example` (allowed back in with `!`);
- `.git`, `test-fixtures`, `infra/cdk.out`, `infra/cdk-outputs.json`, `**/*.log`, coverage output, Playwright reports;
- `openspec`, `dev`, `system-design` and Markdown files.

The other workspace projects (`apps/web`, `apps/e2e`, `infra`) stay in the context. Their sources are small, and `pnpm install --frozen-lockfile` expects every project the lockfile lists to be there.

The secret entries are the important part: the requirement is that no `.env` file can reach an image even by accident. A task checks this by listing the files in the built image.

### D4. FFmpeg from Debian's packages

- **Choice:** `apt-get install --no-install-recommends ffmpeg` in the worker's runtime stage. On Debian 13 that's FFmpeg 7.1. `FFPROBE_PATH` and `FFMPEG_PATH` keep their defaults.
- **Why:** Debian's packages get security updates through the base image, and the install needs no third-party download.
- **Check:** the host has 9.1, and the transcoder's arguments were written against it. To prove 7.1 handles the same arguments, a task runs the worker's FFmpeg-backed unit tests (`ffprobe-media-probe`, `ffmpeg-media-transcoder`) in a container from the build stage with the same FFmpeg package installed. If they fail, fall back to (a) below.
- **Result:** Debian 13 installs FFmpeg 7.1.6. The worker's real-FFmpeg tests (probe, transcoder, media activities: 54 tests across 5 files) pass against it, so the Debian package stays.
- **Alternatives:**
  - (a) Copy a static FFmpeg build from a pinned image, such as a versioned static-ffmpeg image. That gives the same major version as development, but updates are then up to us.
  - (b) Use the host's FFmpeg. It isn't available on Fargate.

### D5. Non-root, with `tini` as PID 1

- **Choice:** the runtime image installs `tini` and uses `ENTRYPOINT ["tini", "--"]` with `CMD ["node", "dist/main.js"]`. It runs as the `node` user (uid 1000), which the base image already has, and `/app` is owned by root and read-only to that user.
- **Why `tini`:**
  - Node as PID 1 gets no default signal handling. The worker also starts `ffmpeg` child processes, and if one is orphaned during shutdown, nothing would reap it.
  - `tini` forwards `SIGTERM` to Node, where `enableShutdownHooks()` already stops the HTTP server or the Temporal worker, and it reaps zombies.
  - Putting it in the image means the behavior is the same under compose and ECS. ECS's `initProcessEnabled` and compose's `init: true` do the same thing, but each would have to be set on the platform.
- **Stop timeout:** in compose the worker gets `stop_grace_period: 60s`, so an activity in progress can wind down. ECS's `stopTimeout` (at most 120 s) is set in the next change.

### D6. A one-off migration command in the API image

- **Choice:** a new `apps/api/src/migrate.ts`, compiled to `dist/migrate.js` and run as `node dist/migrate.js`. It:
  - reads and checks `DATABASE_URL` with a small Zod schema (not the API's full env schema, which would demand bucket names and a JWT secret);
  - calls `runMigrations()` from `@repo/db`;
  - logs how long it took, and exits with 0 on success or 1 on error.

  The API doesn't migrate on startup.

- **Why:**
  - Several API tasks starting at once would race to migrate.
  - A failed migration should stop a deploy before new code takes traffic, not crash-loop every API task.
  - The migrations belong to `@repo/db`, but the API image is the one that already has that package with its SQL, and staging only needs one image to run it.
- **How it runs:**
  - In compose, a `migrate` service uses the API image with this command. The `api` service depends on it with `condition: service_completed_successfully`.
  - In staging, the next change runs it as a one-off ECS task before updating the services.
- **Concurrency:** Drizzle's migrator doesn't lock against parallel runs. Running the command only once per deploy is the safeguard, and it's documented.
- **Alternatives:**
  - (a) `runMigrations()` in the API's bootstrap. Simplest, but it has the race and crash-loop problems above.
  - (b) `drizzle-kit migrate` in the image. That would need the dev dependency and its config file at run time.
  - (c) A separate migration image. That's one more image to build and push for a few lines of code.
- **Layout:** the logic is `migrateDatabase()` in `migrate-database.ts`, which returns the exit code. `migrate.ts` is a two-line entry point that sets `process.exitCode`, so importing the logic in a test never runs a migration.
- **Tests:** `runMigrations()` connects with postgres.js over TCP, which PGlite (in-process) can't serve. So:
  - a unit test covers `migrateDatabase()` with a fake `apply`: success returns 0, a thrown error returns 1, and a missing or non-Postgres `DATABASE_URL` returns 1 without connecting;
  - the real behavior is checked against the local Postgres. Running the command twice gives exit 0 both times with nothing applied the second time, and an unreachable database gives exit 1 (tasks 2.2 and 4.6). The e2e setup also runs `runMigrations()` on every run.
- **Quiet runs:** `runMigrations()` now opens its own single connection with Postgres NOTICE output turned off. Without that, every run after the first printed two `already exists, skipping` notices from the migrator's `IF NOT EXISTS` statements.

### D7. Compose services under an `apps` profile

- **Choice:** `docker-compose.yml` gains `migrate`, `api` and `worker` services with `profiles: [apps]`.
  - `docker compose up --wait` keeps starting only Postgres and Temporal for `pnpm dev`.
  - `docker compose --profile apps up --build` adds the containers.
- **Configuration:** each service reads its app's existing env file (`env_file: apps/api/.env`, `apps/worker/.env`) and overrides only what differs inside the compose network:
  - `DATABASE_URL` points at `postgres:5432`;
  - `TEMPORAL_ADDRESS` is `temporal:7233`.

  The API publishes `3001:3001`, so the web app started with `pnpm --filter @repo/web dev` uses it unchanged. `CORS_ORIGIN` and the cookie settings stay as they are. The container API and the `pnpm dev` API use the same port, so only one of them runs at a time, as documented.

- **`NODE_ENV=production` in the containers.** The env files say `development`, which makes both apps log through `pino-pretty`, a dev dependency the image doesn't have, and makes the API seed the development user. Compose sets `NODE_ENV=production`, as a deployed stage would, and blanks `DEV_USER_EMAIL` and `DEV_USER_PASSWORD`. The env schema treats a blank as unset, and it rejects both in production. The logs are JSON, and sign-in uses an existing user (the dev database already has the development user) or sign-up. Found when the first worker container exited on `unable to determine transport target for "pino-pretty"`.
- **Dependencies:** `depends_on` with `service_healthy` on Postgres and Temporal. The API also has a healthcheck that calls `GET /health` with `node -e "fetch(…)"`, since the slim image has no `curl`.
- **Alternatives:**
  - (a) A separate `docker-compose.apps.yml`. It works, but it needs `-f` flags, and profiles are the built-in way to keep services opt-in.
  - (b) New `.env.docker` files. They'd duplicate the settings `pnpm infra:env` already writes, and could drift from them.

### D8. AWS credentials in local containers: the host's sign-in, read-only

- **Choice:** mount the host's AWS config file and SSO token cache (`~/.aws/config` and `~/.aws/sso/`) read-only under `/home/node/.aws`. `~/.aws/credentials` is never mounted, so long-lived keys a developer keeps there for other work can't reach the containers. The source path comes from `AWS_CONFIG_DIR`, defaulting to `~/.aws`. The env files already set `AWS_PROFILE` and `AWS_ROLE_ARN`, so the app code's chain is unchanged:
  1. The SSO profile reads the cached sign-in from the mounted `sso/cache`.
  2. The app assumes its own role.
- **Why:**
  - It keeps the requirement that no long-lived keys exist anywhere.
  - Each container still runs as its app's least-privilege role.
  - It matches how ECS will work: the code doesn't know which source the credentials came from.
- **Read-only:**
  - The SDK can't write a refreshed SSO token back to the cache.
  - When the sign-in expires, requests fail with a credentials error until the developer runs `aws sso login` on the host. That's the existing "Sign-in expired" scenario, and no job is lost.
  - Read-only also means a container can't change the developer's AWS config.
- **Alternatives:**
  - (a) Export temporary keys into the container's environment with `aws configure export-credentials`. They expire after the session length, and they put keys in the environment, which the spec forbids.
  - (b) Mount read-write. Token refresh would work, but the container could modify the host's config. That isn't worth it for a dev convenience.
- **No new IAM:** the roles and trust policies don't change, and there's no new external service, interface or permission.

### Sketch of the next change: the staging stage

This is only for orientation, so this change's choices fit. The next change decides it.

- `cdk deploy` builds both images with `ContainerImage.fromAsset` (repository root as context, `file: 'apps/<app>/Dockerfile'`, platform `linux/amd64`) and pushes them to ECR.
- The API and worker run on Fargate with their existing roles as task roles. The trust principal changes to `ecs-tasks.amazonaws.com`, and `AWS_PROFILE` and `AWS_ROLE_ARN` are unset.
- The migration runs as a one-off task from the API image.
- Temporal Cloud needs TLS and an API key. Those are new settings in both env schemas, with the key in Secrets Manager.
- One CloudFront distribution sends `/*` to the web build in S3 and `/api/*` to the load balancer, giving one HTTPS origin. How the `/api` prefix reaches the API is decided there.

## Failure modes

| Failure                                            | What happens                                                                                                                             | Where it shows                                                                       |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| A migration fails                                  | `migrate` exits 1, and compose doesn't start `api`                                                                                       | The `migrate` container log. In staging, the deploy stops before the services update |
| Postgres or Temporal not healthy                   | The app containers wait (`depends_on` with `service_healthy`)                                                                            | `docker compose ps`                                                                  |
| The AWS sign-in expired, or `~/.aws` isn't mounted | Storage and queue calls fail with a credentials error. Upload events stay in the queue and are retried after sign-in, as with `pnpm dev` | API and worker logs. Uploads fail to start in the UI with the existing error         |
| FFmpeg missing or incompatible in the image        | The worker refuses to start (existing check), or the transcode step fails and the job is marked failed with the step's error, as today   | The worker log, and the job page's failed step                                       |
| Container stopped mid-activity                     | `tini` passes `SIGTERM`, the worker stops polling, and the running activity finishes or is retried by Temporal after its timeout         | The worker log. The job continues when a worker returns                              |
| Port 3001 already used by `pnpm dev`               | The `api` container fails to bind                                                                                                        | The compose error. The docs say to run one or the other                              |

## Risks / Trade-offs

- [Debian's FFmpeg 7.1 vs 9.1 in development] → The worker's FFmpeg tests run against the image's FFmpeg (D4), with a static build as the fallback.
- [Building on an ARM Mac produces arm64 images that Fargate x86 can't run] → Not relevant on this machine (x86_64). The next change passes `platform: linux/amd64` to the CDK asset.
- [The images are large. Measured: API 506 MB, worker 1.44 GB. In the worker, Debian's FFmpeg adds about 450 MB of shared libraries, and `@temporalio/core-bridge` is 154 MB in both, because it ships native binaries for five platforms and only one is used] → Accepted for this change: size doesn't affect correctness, and the images are only built locally for now. For a deployed stage it means a slower first pull on Fargate (about a minute). Two ways to shrink them later:
  - delete the core bridge's other platforms in the build stage (saves about 120 MB per image);
  - use a static FFmpeg build with only the codecs the worker uses.
- [`pnpm deploy` quirks under pnpm 10 (`inject-workspace-packages`, packing by `files`)] → The first task builds the API image and lists what's inside before anything else depends on it.
- [`~/.aws` resolution on Windows in compose] → `AWS_CONFIG_DIR` overrides the default, and a task checks it on this Windows machine.
- [Two places to run the apps: `pnpm dev` and containers] → Containers are documented for checking images and staging parity, and `pnpm dev` stays the daily workflow.

## Migration Plan

Nothing deployed changes.

- Developers who don't use the `apps` profile see no difference.
- The `files` fields and the new `migrate.js` don't change how `pnpm dev`, the tests or the e2e suite run.
- Rollback is a revert of the change.
