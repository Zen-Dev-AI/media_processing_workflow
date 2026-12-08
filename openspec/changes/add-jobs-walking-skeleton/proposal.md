# Proposal

## Why

The platform's core promise is "start a job, a Temporal workflow processes it, the UI shows its status", and none of that path exists yet. Before adding real media processing, we need one thin, working thread through every layer (API, Temporal, a worker, Postgres, the web UI, e2e tests) so that the riskiest integration (Temporal's TypeScript SDK with NestJS 12, ESM and TypeScript 7) is proven while it is the only unknown.

## What Changes

- Add a `jobs` concept: a job is created through the API, processed by a Temporal workflow, and moves through `queued -> running -> succeeded | failed`.
- `POST /jobs` creates a job and starts its workflow; `GET /jobs` lists jobs with their current status and error message.
- Postgres is the source of truth for job status. The workflow records its progress by writing status through activities; the API and UI never query Temporal for status.
- New `apps/worker`: a NestJS app with no HTTP server that hosts a Temporal worker. The workflow runs a dummy processing step only.
- `POST /jobs` accepts a **temporary** `scenario` field (`succeed` | `fail`, default `succeed`) that makes the dummy step succeed or fail, so the failure path can be tested end to end. It will be replaced by real job input (a media file reference) in a later change.
- A read-only jobs page in the web UI that lists jobs and polls for status updates. The UI cannot create or change jobs.
- The Temporal dev server is added to `docker-compose.yml`, so `docker compose up` + `pnpm dev` still runs everything.

## Out of Scope

- File upload, object storage, ffprobe/ffmpeg, or any real media processing.
- Creating, retrying or cancelling jobs from the UI.
- The workflow graph view and per-step progress.
- Live push updates (SSE or websockets); the UI polls.
- Authentication and per-user jobs.
- A transactional outbox for "insert job + start workflow" (see design.md for the simpler approach taken).
- A production Temporal deployment or Temporal Cloud.

## Capabilities

### New Capabilities

- `jobs`: creating, processing and reporting the status of processing jobs: job lifecycle states, how a job's outcome and error are recorded, and how jobs are listed.

### Modified Capabilities

<!-- None: no specs exist yet. -->

## Impact

- **New app:** `apps/worker` (`@repo/worker`), depending on `@repo/contracts` and `@repo/db`.
- **`@repo/contracts`:** new `jobs` schemas (job status, create-job request, job response, workflow input).
- **`@repo/db`:** new `jobs` table and migration.
- **`apps/api`:** new `jobs` module and a Temporal client; new env config for the Temporal address and task queue.
- **`apps/web`:** new read-only jobs page and nav link.
- **`apps/e2e`:** jobs tests; the e2e run now needs Temporal and the worker running.
- **Infrastructure:** a `temporal` service in `docker-compose.yml` (dev server, ports 7233 and 8233).
- **Dependencies:** `@temporalio/client` (api), `@temporalio/worker`, `@temporalio/workflow`, `@temporalio/activity` (worker).
