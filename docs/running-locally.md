# Running Locally

This guide covers everything needed to run, inspect, reset, and troubleshoot the monorepo on your local machine.

## Prerequisites

- **Node.js `>= 22.0.0`** — check with `node -v`
- **pnpm `10.x`** — check with `pnpm -v` (or enable via `corepack enable`)
- **Docker** with Docker Compose v2 — check with `docker compose version`
- **FFmpeg** (the worker runs `ffprobe`) — check with `ffprobe -version`. Install it with one of:
  ```bash
  winget install Gyan.FFmpeg   # Windows (open a new terminal afterwards)
  brew install ffmpeg          # macOS
  sudo apt install ffmpeg      # Debian / Ubuntu
  ```
  The worker refuses to start without it. If `ffprobe` is not on your `PATH`, set `FFPROBE_PATH` in `apps/worker/.env` to its full path.
- **A free LocalStack account** (local S3 and SQS) — see [LocalStack](#localstack-s3-and-sqs) below for the one-time token setup.

---

## 1. Environment Files

The monorepo reads `.env` files per workspace. Copy all five templates before starting:

**macOS / Linux:**

```bash
cp .env.example .env
cp packages/db/.env.example packages/db/.env
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
cp apps/worker/.env.example apps/worker/.env
```

**Windows (PowerShell):**

```powershell
Copy-Item .env.example .env
Copy-Item packages/db/.env.example packages/db/.env
Copy-Item apps/api/.env.example apps/api/.env
Copy-Item apps/web/.env.example apps/web/.env
Copy-Item apps/worker/.env.example apps/worker/.env
```

Then put your LocalStack auth token in the root `.env` (never in `.env.example`, and never committed):

```bash
LOCALSTACK_AUTH_TOKEN=<your token from app.localstack.cloud>
```

### Default Local Ports & URLs

| Service                          | Default URL             | Configured By                                       |
| -------------------------------- | ----------------------- | --------------------------------------------------- |
| PostgreSQL                       | `localhost:5433`        | `POSTGRES_PORT`, `DATABASE_URL`                     |
| Temporal server (gRPC)           | `localhost:7233`        | `TEMPORAL_PORT`, `TEMPORAL_ADDRESS`                 |
| Temporal Web UI                  | `http://localhost:8233` | `TEMPORAL_UI_PORT`                                  |
| LocalStack (S3 + SQS)            | `http://localhost:4566` | `LOCALSTACK_PORT`, `AWS_ENDPOINT_URL`               |
| NestJS API (`@repo/api`)         | `http://localhost:3001` | `API_PORT`                                          |
| TanStack Start Web (`@repo/web`) | `http://localhost:3000` | Vite dev/preview server (`apps/web/vite.config.ts`) |

> The Docker PostgreSQL container is published on host port **5433**, not 5432, so it never collides with a natively installed PostgreSQL (which usually owns 5432). Inside the container it still listens on 5432.

> **Important:** The web app is an SPA, so the browser calls the API directly at `VITE_API_URL`. `CORS_ORIGIN` must match the exact origin you open the web app on (`http://localhost:3000`, not `http://127.0.0.1:3000`), or the API will reject its requests.

---

## 2. Local Services (Docker Compose)

`docker-compose.yml` runs three services: PostgreSQL 16, the Temporal dev server and LocalStack.

Start them in the background and wait until all of them report healthy:

```bash
docker compose up -d --wait
```

> Without `--wait`, the command returns before PostgreSQL accepts connections, and an immediate `pnpm db:migrate` can fail with no error message.

Check container status at any time:

```bash
docker compose ps
```

### Applying Migrations

Run pending Drizzle migrations from the repository root:

```bash
pnpm db:migrate
```

### Inspecting or Resetting the Database

- **Open Drizzle Studio** (visual DB browser):
  ```bash
  pnpm --filter @repo/db exec drizzle-kit studio
  ```
- **Open `psql` inside the Postgres container:**
  ```bash
  docker compose exec postgres psql -U postgres -d app_db
  ```
- **View Postgres logs:**
  ```bash
  docker compose logs -f postgres
  ```
- **Stop Postgres (keeping data):**
  ```bash
  docker compose stop
  ```
- **Wipe all local data (PostgreSQL and Temporal) and recreate from scratch:**
  ```bash
  docker compose down -v
  docker compose up -d --wait
  pnpm db:migrate
  ```

### Temporal Dev Server

The `temporal` service runs `temporal server start-dev` from the official `temporalio/temporal` image: a single process with the Temporal server, SQLite persistence and the Web UI. It is for local development only.

- **Web UI:** open `http://localhost:8233` to see workflow runs, their event history, inputs, results and failures.
- **Data:** workflow history is stored in the `temporaldata` volume, so it survives `docker compose restart` and `docker compose stop`.
- **Run Temporal CLI commands** inside the container (no host install needed):
  ```bash
  docker compose exec temporal temporal workflow list
  ```
- **View Temporal logs:**
  ```bash
  docker compose logs -f temporal
  ```
- **Wipe Temporal history only** (keeps PostgreSQL data):
  ```bash
  docker compose rm -sf temporal
  docker volume rm media_processing_workflow_temporaldata
  docker compose up -d --wait temporal
  ```

### LocalStack (S3 and SQS)

The `localstack` service emulates S3 and SQS for media uploads. It needs a free LocalStack account:

1. Sign up at `https://app.localstack.cloud` and copy your auth token (Settings, Auth Tokens).
2. Put it in the root `.env` as `LOCALSTACK_AUTH_TOKEN=...`. `docker compose` refuses to start without it.

On every start, `docker/localstack/ready.d/01-media-ingestion.sh` creates the resources below. The service reports healthy once that script has succeeded.

| Resource                                                              | Dev                 | e2e                     |
| --------------------------------------------------------------------- | ------------------- | ----------------------- |
| Landing bucket (browser uploads, expire after 1 day, CORS for `POST`) | `ingest`            | `ingest-e2e`            |
| Long-term bucket (processed source files)                             | `media`             | `media-e2e`             |
| Upload events queue (`s3:ObjectCreated:*` on `uploads/`)              | `ingest-events`     | `ingest-events-e2e`     |
| Dead-letter queue (after 10 failed receives)                          | `ingest-events-dlq` | `ingest-events-e2e-dlq` |

LocalStack keeps no state: a restart recreates empty buckets and queues, and uploaded files are lost. Jobs in Postgres keep their recorded metadata.

- **Inspect resources** with the AWS CLI inside the container (no host install needed):
  ```bash
  docker compose exec localstack aws --endpoint-url=http://localhost:4566 s3 ls s3://ingest --recursive
  docker compose exec localstack aws --endpoint-url=http://localhost:4566 s3 ls s3://media --recursive
  docker compose exec localstack aws --endpoint-url=http://localhost:4566 sqs get-queue-attributes --queue-url http://localhost:4566/000000000000/ingest-events-dlq --attribute-names ApproximateNumberOfMessages
  ```
  The container already has dummy credentials; LocalStack accepts any.
- **Check the init script:**
  ```bash
  curl http://localhost:4566/_localstack/init/ready
  # Expected: {"completed": true, "scripts": [{... "state": "SUCCESSFUL"}]}
  ```
- **View LocalStack logs:**
  ```bash
  docker compose logs -f localstack
  ```
- **Reset it** (empty buckets and queues):
  ```bash
  docker compose restart localstack
  ```

---

## 3. Starting Development Servers

### Run Everything Together (Recommended)

```bash
pnpm dev
```

What happens under the hood:

1. Turborepo runs `^build` first, compiling `@repo/contracts` and `@repo/db` to `dist/`.
2. All workspace `dev` tasks start in parallel via Turborepo's TUI:
   - `@repo/contracts` and `@repo/db` run `tsc --watch` so contract/schema changes recompile automatically.
   - `@repo/api` compiles into `dist-dev/` and runs `tsc --watch` plus `node --watch dist-dev/main.js` on `http://localhost:3001`.
   - `@repo/worker` does the same (no HTTP port): it connects to Temporal on `localhost:7233` and polls the `media-processing` task queue. It needs the `temporal` compose service running. Its settings are in `apps/worker/.env` (copy from `apps/worker/.env.example`).
   - `@repo/web` runs `vite dev --port 3000` on `http://localhost:3000`.

### Run Individual Workspaces

If you prefer separate terminal tabs:

```bash
# 1. Build shared packages once (or run their dev watchers)
pnpm --filter @repo/contracts --filter @repo/db build

# 2. Terminal A — API
pnpm --filter @repo/api dev

# 3. Terminal B — Web
pnpm --filter @repo/web dev
```

### Run Production Builds Locally

To test the exact compiled output used in production and CI:

```bash
pnpm build
```

Then start the built servers in two terminals:

```bash
# Terminal A — Compiled NestJS API (node dist/main.js)
pnpm --filter @repo/api start

# Terminal B — Preview of the built SPA (serves apps/web/dist/client)
pnpm --filter @repo/web start
```

---

## 4. Verifying Your Local Setup

1. **API health check:**
   ```bash
   curl http://localhost:3001/health
   # Expected: {"status":"ok"}
   ```
2. **Todos CRUD walkthrough in the browser:**
   - Open `http://localhost:3000/todos`.
   - Create a todo, check it off, edit it, reload the page to confirm PostgreSQL persistence, and delete it.

---

## 5. Running Playwright E2E Tests Locally

1. Install Chromium once:
   ```bash
   pnpm --filter @repo/e2e exec playwright install chromium
   ```
2. Ensure Postgres is running (`docker compose up -d`) and shared packages are built (`pnpm build`).
3. Run the suite:
   ```bash
   pnpm test:e2e
   ```

> **Note:** The suite never touches your dev servers or dev data. It creates and migrates its own database (`app_db_test`), and starts its own API on `:3101` and web app on `:3100`, so it can run while `pnpm dev` is up. Each test truncates `todos` in `app_db_test` only.

For interactive debugging with Playwright's UI runner:

```bash
pnpm --filter @repo/e2e test:e2e:ui
```

---

## 6. Troubleshooting

| Symptom                                                                         | Cause & Fix                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ECONNREFUSED 127.0.0.1:5433`                                                   | PostgreSQL container is not running. Run `docker compose up -d` and verify `docker compose ps`.                                                                                                                               |
| `connect ECONNREFUSED` on port `7233`                                           | The Temporal container is not running or not healthy yet. Run `docker compose up -d --wait` and check `docker compose logs temporal`.                                                                                         |
| `required variable LOCALSTACK_AUTH_TOKEN is missing a value`                    | Put your LocalStack auth token in the root `.env` (see [LocalStack](#localstack-s3-and-sqs)).                                                                                                                                 |
| `localstack` stays unhealthy                                                    | The init script failed. Check `curl http://localhost:4566/_localstack/init/ready` and `docker compose logs localstack`.                                                                                                       |
| Worker exits with `ffprobe not found`                                           | Install FFmpeg (see Prerequisites) and open a new terminal, or set `FFPROBE_PATH` in `apps/worker/.env` to the full path of `ffprobe`.                                                                                        |
| Temporal logs `unable to open database file (14)`                               | The Temporal data volume is not writable by the container's non-root `temporal` user. Keep the volume mounted at `/home/temporal` (as in `docker-compose.yml`), then recreate it with the "Wipe Temporal history only" steps. |
| `relation "todos" does not exist`                                               | Migrations haven't been applied yet. Run `pnpm db:migrate`.                                                                                                                                                                   |
| Port `3000`, `3001`, or `5433` already in use                                   | Stop the conflicting local process, or change `POSTGRES_PORT` / `API_PORT` in your `.env` files (and update `DATABASE_URL`, `VITE_API_URL`, `CORS_ORIGIN`).                                                                   |
| TypeScript complains about missing exports from `@repo/contracts` or `@repo/db` | Clean and rebuild workspace outputs: `pnpm clean && pnpm build`.                                                                                                                                                              |
