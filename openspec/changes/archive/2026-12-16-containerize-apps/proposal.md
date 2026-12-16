# Proposal

## Why

The API and worker only run from source on a developer's machine: `pnpm dev` compiles them with `tsc` and runs `node` against the workspace's `node_modules`, and the worker uses whatever FFmpeg the developer installed. The next goal is a short-lived public staging stage. In that stage the API and worker run on ECS Fargate, Temporal Cloud handles orchestration, Postgres is Aurora, and one CloudFront distribution serves the web app from S3 and routes `/api/*` to the load balancer. ECS runs container images, so the apps need images first.

This change does only that step: images for the API and the worker that build from the monorepo and run the same way locally as they will on ECS. That way the images get proven against the local Postgres and Temporal and the `dev` AWS stage before any staging infrastructure exists.

## What Changes

- A `Dockerfile` for `apps/api` and one for `apps/worker`, built from the repository root:
  - multi-stage, so the runtime image holds only the compiled app, its production dependencies and the workspace packages it uses (`@repo/db` with its SQL migrations, `@repo/contracts`);
  - Debian slim Node base, because Temporal's native module ships only glibc builds;
  - running as a non-root user, and stopping cleanly on `SIGTERM`;
  - the worker image includes FFmpeg (`ffprobe` and `ffmpeg`), so it no longer depends on the host's install.
- A `.dockerignore` at the root that keeps `.env` files, `node_modules`, build output, git data and test fixtures out of the build context.
- A one-off migration command in the API image, `node dist/migrate.js`, which applies the Drizzle migrations through `runMigrations()`. Locally a compose service runs it before the API starts; in staging it will run as a one-off ECS task. Today migrations only run through `drizzle-kit`, a dev dependency that won't be in the image.
- `docker-compose.yml` gains `api`, `worker` and `migrate` services under an `apps` profile:
  - `docker compose up` still starts only Postgres and Temporal, so `pnpm dev` is unchanged;
  - `docker compose --profile apps up --build` runs the containers against the same Postgres and Temporal and the `dev` stage;
  - AWS access works as it does today: the containers read the developer's AWS sign-in from a read-only mount of `~/.aws` and assume each app's own role. No AWS keys are passed in.
- `dev/running-locally.md` documents running the apps as containers.

Out of scope:

- The staging stage itself: ECS, the load balancer, Aurora, Temporal Cloud, Secrets Manager and CloudFront. That is the next change, and its design is sketched in `design.md` here so this change's choices fit it.
- Connecting to Temporal Cloud (TLS and an API key). The next change adds those settings.
- A container for the web app. In staging it is a static build on S3 behind CloudFront.
- Pushing images to a registry. In the next change, `cdk deploy` builds and pushes them to ECR.
- CI/CD. It comes after the staging stage.
- Changing how `pnpm dev` or the e2e suite runs the apps.

## Capabilities

### New Capabilities

- `container-images`: the API and worker can be built as container images from the monorepo and run from them. The images hold no secrets or dev tooling, run as non-root and stop cleanly. The worker image carries its own FFmpeg. A database is migrated from the API image, and the containers can run locally against the `dev` stage.

### Modified Capabilities

- `aws-environments`: "Apps use temporary credentials" now also covers the apps running as local containers. They use the same assumed-role temporary credentials from the developer's sign-in, and no AWS keys are added to the image or the container's environment.

## Impact

- New: `apps/api/Dockerfile`, `apps/worker/Dockerfile`, `.dockerignore`, `apps/api/src/migrate.ts` (and its spec).
- Changed: `docker-compose.yml`, `dev/running-locally.md`, `dev/architecture.md` (how the apps are packaged), and possibly `.npmrc` (for `pnpm deploy`; see design D2).
- No change to application behavior, API contracts, the database schema or the CDK stacks.
- Developer machines need Docker, which they already have for Postgres and Temporal. Building the worker image downloads FFmpeg from the Debian package mirrors.
