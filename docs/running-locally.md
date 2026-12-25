# Running Locally

This guide covers everything needed to run, inspect, reset, and troubleshoot the monorepo on your local machine.

## Prerequisites

- **Node.js `>= 22.0.0`** — check with `node -v`
- **pnpm `10.x`** — check with `pnpm -v` (or enable via `corepack enable`)
- **Docker** with Docker Compose 2.30 or later — check with `docker compose version`
- **FFmpeg** (the worker runs `ffprobe` and `ffmpeg`) — check with `ffprobe -version` and `ffmpeg -version`. Install it with one of:
  ```bash
  winget install Gyan.FFmpeg   # Windows (open a new terminal afterwards)
  brew install ffmpeg          # macOS
  sudo apt install ffmpeg      # Debian / Ubuntu
  ```
  The worker refuses to start without it. If `ffprobe` or `ffmpeg` is not on your `PATH`, set `FFPROBE_PATH` or `FFMPEG_PATH` in `apps/worker/.env` to its full path.
- **AWS CLI v2** — check with `aws --version`.
- **An AWS account you can sign in to with IAM Identity Center (SSO)**, set up as a profile in `~/.aws/config` (`aws configure sso`). S3 and SQS come from a real AWS stage, not a local emulator; see [AWS Dev Stage](#aws-dev-stage-s3-and-sqs) for the one-time setup.

Then install the dependencies:

```bash
pnpm install
```

---

## 1. Environment Files

The monorepo reads `.env` files per workspace. Copy all six templates before starting:

**macOS / Linux:**

```bash
cp .env.example .env
cp packages/db/.env.example packages/db/.env
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
cp apps/web/.env.development.local.example apps/web/.env.development.local
cp apps/worker/.env.example apps/worker/.env
```

**Windows (PowerShell):**

```powershell
Copy-Item .env.example .env
Copy-Item packages/db/.env.example packages/db/.env
Copy-Item apps/api/.env.example apps/api/.env
Copy-Item apps/web/.env.example apps/web/.env
Copy-Item apps/web/.env.development.local.example apps/web/.env.development.local
Copy-Item apps/worker/.env.example apps/worker/.env
```

Then deploy the AWS dev stage (see [AWS Dev Stage](#aws-dev-stage-s3-and-sqs)): `pnpm infra:deploy dev` fills in the AWS keys in `apps/api/.env` and `apps/worker/.env`.

### Auth settings (`apps/api/.env`)

The API refuses to start without `JWT_SECRET`, the key that signs access tokens. Generate one (32 random bytes) and paste it into `apps/api/.env`:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

The other auth settings have working defaults:

| Setting                   | Default     | Meaning                                                                                                                               |
| ------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`              | (required)  | HS256 signing key, at least 32 bytes. Changing it signs everyone out within 15 minutes.                                               |
| `JWT_ISSUER`              | `media-api` | `iss` claim of access tokens.                                                                                                         |
| `JWT_AUDIENCE`            | `media-web` | `aud` claim of access tokens.                                                                                                         |
| `ACCESS_TOKEN_TTL`        | `15m`       | Access token lifetime (`900s`, `15m`, `1h`, ...).                                                                                     |
| `REFRESH_TOKEN_TTL`       | `7d`        | How long a sign-in lasts, however often it refreshes; also the refresh cookie's `Max-Age`.                                            |
| `COOKIE_SECURE`           | `true`      | Marks the refresh cookie `Secure`. Browsers accept that on `http://localhost`; see below.                                             |
| `THROTTLE_LIMIT`          | `600`       | Requests per minute per IP across the API. Sign-in and sign-up have their own limit: 5 per email per 15 min.                          |
| `TRUSTED_PROXY_HOPS`      | `0`         | Proxies in front of the API that append to `X-Forwarded-For`, so the limits see the visitor's IP. Leave at 0 locally; staging sets 2. |
| `JOB_EVENTS_MAX_STREAMS`  | `100`       | Open `GET /job-events` streams per API instance; one more gets 503.                                                                   |
| `JOB_EVENTS_HEARTBEAT_MS` | `15000`     | Heartbeat interval on an open stream (1000 to 30000 ms).                                                                              |

`COOKIE_SECURE=false` is only for opening the web app over plain HTTP on a host other than `localhost` (another machine on your network, say): browsers drop `Secure` cookies there, so you would be signed out on every reload. With it off, the cookie is named `media-refresh` instead of `__Secure-media-refresh` (browsers refuse the `__Secure-` prefix without `Secure`). Leave it on otherwise.

### Development user

So you don't have to sign up after every database reset, the API can create a fixed account for you when it starts, and the web app can pre-fill the sign-in form with it. Both are off until you fill in the settings, and they only work in development.

1. Generate a password (24 random characters):

   ```bash
   node -e "console.log(require('node:crypto').randomBytes(18).toString('base64url'))"
   ```

2. In `apps/api/.env`, set `DEV_USER_EMAIL=admin@test.com` and `DEV_USER_PASSWORD=<the password>`. When `NODE_ENV=development`, the API creates that account on startup if it doesn't exist, and logs `Development user admin@test.com created` (or `already exists`). It never logs the password.
3. In `apps/web/.env.development.local` (copied from its `.example`), set `VITE_DEV_USER_EMAIL` and `VITE_DEV_USER_PASSWORD` to the same values. In `pnpm dev`, the sign-in form then starts filled in, so you only click **Sign in**. Vite reads this file only in development, so a production build never contains the values. The sign-up form stays empty.

Both files are gitignored. Keep the real password out of committed files, including the `.example` files.

Things to know:

- **An existing account is never changed.** Changing `DEV_USER_PASSWORD` doesn't update an account that already exists. To apply a new password, delete the user (`DELETE FROM users WHERE email = 'admin@test.com';` in psql) or [reset the database](#inspecting-or-resetting-the-database), then restart the API.
- **It is an ordinary account.** It has no extra rights, and signing out and back in works as usual.
- **Never in production.** With `NODE_ENV=production`, the API refuses to start if either `DEV_USER_*` setting is set. `NODE_ENV` defaults to `development`, so a deployment must set `NODE_ENV=production` explicitly and must not reuse a development `.env`.
- **Not in the e2e suite.** The Playwright config blanks all four settings for the servers it starts, so tests begin with an empty form and no development user.

> **Upgrading from the LocalStack setup?** Delete `LOCALSTACK_AUTH_TOKEN` and `LOCALSTACK_PORT` from the root `.env`, and `AWS_ENDPOINT_URL`, `S3_FORCE_PATH_STYLE`, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` from the app `.env` files. The apps ignore them (their env schemas no longer declare them), but anything that loads the files directly, such as `node --env-file=.env`, would hand those dummy credentials to the AWS SDK.

### Worker settings (`apps/worker/.env`)

Beyond the AWS keys that `pnpm infra:env dev` writes, the worker's settings have working defaults:

| Setting                 | Default            | Meaning                                                                                                   |
| ----------------------- | ------------------ | --------------------------------------------------------------------------------------------------------- |
| `TEMPORAL_TASK_QUEUE`   | `media-processing` | Main task queue. Transcodes run on the same name with `-transcode` appended.                              |
| `TRANSCODE_CONCURRENCY` | `2`                | Transcodes (preview, HLS renditions) running at once. Raise it on a machine with more cores.              |
| `CAPTIONS_ENABLED`      | `true`             | Captions through Amazon Transcribe, about $0.024 per minute of audio. `false` skips the step.             |
| `RECONCILE_INTERVAL`    | `2m`               | How often the `reconcile-jobs-<task queue>` Schedule checks for jobs whose run ended (`30s`, `2m`, `1h`). |
| `FFPROBE_PATH`          | `ffprobe`          | ffprobe binary: a name on `PATH` or a full path.                                                          |
| `FFMPEG_PATH`           | `ffmpeg`           | ffmpeg binary: a name on `PATH` or a full path.                                                           |

Transcodes write temporary files under your system temp folder (`media-worker/<jobId>/`) and remove them when each attempt ends. If a worker crashes, its retry removes the step's leftovers, and the worker removes any job folder older than 2 hours when it starts.

With captions on, the worker also needs `ANALYSIS_EVENTS_QUEUE_URL` and `ANALYSIS_JOB_PREFIX`, which `pnpm infra:env dev` writes. If it stops at startup saying they're required, your `dev` stage is older than captions: run `pnpm infra:deploy dev`, or set `CAPTIONS_ENABLED=false`.

### Default Local Ports & URLs

| Service                          | Default URL             | Configured By                                       |
| -------------------------------- | ----------------------- | --------------------------------------------------- |
| PostgreSQL                       | `localhost:5433`        | `POSTGRES_PORT`, `DATABASE_URL`                     |
| Temporal server (gRPC)           | `localhost:7233`        | `TEMPORAL_PORT`, `TEMPORAL_ADDRESS`                 |
| Temporal Web UI                  | `http://localhost:8233` | `TEMPORAL_UI_PORT`                                  |
| NestJS API (`@repo/api`)         | `http://localhost:3001` | `API_PORT`                                          |
| TanStack Start Web (`@repo/web`) | `http://localhost:3000` | Vite dev/preview server (`apps/web/vite.config.ts`) |

> The Docker PostgreSQL container is published on host port **5433**, not 5432, so it never collides with a natively installed PostgreSQL (which usually owns 5432). Inside the container it still listens on 5432.

> **Important:** The web app is an SPA, so the browser calls the API directly at `VITE_API_URL`. `CORS_ORIGIN` must match the exact origin you open the web app on (`http://localhost:3000`, not `http://127.0.0.1:3000`), or the API will reject its requests.

---

## 2. Local Services (Docker Compose)

`docker-compose.yml` runs two services: PostgreSQL 16 and the Temporal dev server.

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
- **Search attributes:** each time the container starts, it registers the job search attributes (see `docker-compose.yml`), on a new or existing volume. The worker checks for them and doesn't start without them. List them with:
  ```bash
  docker compose exec temporal temporal operator search-attribute list
  ```
  See [Find a job](./temporal-ui-tour.md#find-a-job) for queries that use them.
- **Run Temporal CLI commands** inside the container (no host install needed):
  ```bash
  docker compose exec temporal temporal workflow list
  ```
- **The reconcile Schedule:** the worker creates `reconcile-jobs-media-processing` (named after its task queue) on startup. See it under **Schedules** in the Web UI, or:
  ```bash
  docker compose exec temporal temporal schedule describe -s reconcile-jobs-media-processing
  ```
  Each run is a `reconcileJobs` workflow whose result counts the jobs it checked and reconciled.
- **View Temporal logs:**
  ```bash
  docker compose logs -f temporal
  ```
- **Wipe Temporal history only** (keeps PostgreSQL data). Docker Compose puts your checkout's folder name in front of the volume name, so change `media_processing_workflow` if your folder is called something else:
  ```bash
  docker compose rm -sf temporal
  docker volume rm media_processing_workflow_temporaldata
  docker compose up -d --wait temporal
  ```

### AWS Dev Stage (S3 and SQS)

Uploads and upload events use real S3 and SQS in your AWS account, defined in CDK under `infra/` (see [`infra/`](../infra/README.md)). Local work uses two stages, each a CloudFormation stack with its own buckets, queues and app roles:

| Stage | Stack                | Used by                                | Web origin allowed by CORS |
| ----- | -------------------- | -------------------------------------- | -------------------------- |
| `dev` | `MediaIngestion-dev` | `pnpm dev` (your local API and worker) | `http://localhost:3000`    |
| `e2e` | `MediaIngestion-e2e` | `pnpm test:e2e`                        | `http://localhost:3100`    |

Each stack holds a private landing bucket (uploads expire after a day), its event queue and dead-letter queue, a private media bucket, the analysis events queue (Transcribe reports finished captions there) with its own dead-letter queue, and `ApiRole` and `WorkerRole`. Names are generated by CloudFormation. Idle, a stage costs next to nothing (S3 storage of a few test files, SQS long polls within the free tier).

#### Sign in

The apps, the CDK scripts and the e2e suite all use your SSO profile. Sign in at the start of a session (the session lasts 8 hours by default):

```bash
aws sso login
aws sts get-caller-identity   # check: prints your assumed SSO role
```

Use `aws sso login --profile <name>` and set `AWS_PROFILE=<name>` in your shell if your profile is not `default`. `pnpm infra:env` writes the current `AWS_PROFILE` into the app `.env` files.

#### Bootstrap the account (once per account and region)

CDK needs its `CDKToolkit` stack (an assets bucket and deploy roles) in the account before the first deploy. If another CDK app already bootstrapped the account in `us-east-1`, skip this.

```powershell
pnpm --filter @repo/infra exec cdk bootstrap "aws://$(aws sts get-caller-identity --query Account --output text)/us-east-1"
```

(In bash, the same command works as written.)

#### Deploy

```bash
pnpm infra:deploy dev
```

This builds `@repo/infra`, runs `cdk deploy MediaIngestion-dev`, writes the stack outputs to `infra/cdk-outputs.json` (git-ignored: it contains your account ID), and syncs the dev outputs into `apps/api/.env` and `apps/worker/.env`. CDK asks you to approve IAM changes on the first deploy; pass `--require-approval never` after the stage name to skip the prompt. Deploying `e2e` (`pnpm infra:deploy e2e`) never touches the app `.env` files.

#### Sync env files

`pnpm infra:env dev` rewrites only the managed keys (`AWS_REGION`, `AWS_PROFILE`, `AWS_ROLE_ARN`, `INGEST_BUCKET`, `INGEST_QUEUE_URL`, `INGEST_DLQ_URL`, `MEDIA_BUCKET`, `ANALYSIS_EVENTS_QUEUE_URL`, `ANALYSIS_JOB_PREFIX`) from `infra/cdk-outputs.json`, in place, and leaves every other line alone. Run it after switching profiles or if you edited those keys by hand. Restart `pnpm dev` afterwards.

#### Check the roles

```bash
pnpm infra:check-access dev
```

Assumes `ApiRole` and `WorkerRole` exactly as the apps do and tries 33 allowed and denied actions, then prints a pass/fail table. Safe to run while `pnpm dev` is up.

#### Inspect resources

Bucket and queue names are in `infra/cdk-outputs.json` under `MediaIngestion-dev`. With your SSO profile:

```bash
aws s3 ls s3://<IngestBucketName>/uploads/ --recursive
aws s3 ls s3://<MediaBucketName>/jobs/ --recursive
aws s3 ls s3://<MediaBucketName>/jobs/<jobId>/outputs/ --recursive
aws sqs get-queue-attributes --queue-url <IngestDlqUrl> --attribute-names ApproximateNumberOfMessages
```

A video job's outputs look like this (an audio-only job has only `preview.mp4`, holding AAC audio; a 320x240 video gets only the 360p rendition):

```text
jobs/<jobId>/source
jobs/<jobId>/outputs/thumbnail.jpg
jobs/<jobId>/outputs/preview.mp4
jobs/<jobId>/outputs/captions.vtt
jobs/<jobId>/analysis/transcribe/...      (Transcribe's own files)
jobs/<jobId>/outputs/hls/master.m3u8
jobs/<jobId>/outputs/hls/360p/index.m3u8
jobs/<jobId>/outputs/hls/360p/segment_00000.ts
```

The apps' own calls show in CloudTrail with role session names `media-api` and `media-worker`.

#### Tear down

```bash
pnpm infra:destroy dev
```

Deletes the stack: both buckets (emptied first, files included), all queues and both roles. Pass `--force` to skip the confirmation. Destroying `dev` leaves the app `.env` files pointing at resources that no longer exist; deploy again before the next `pnpm dev`.

After the stack is gone, destroy also cleans up what CloudFormation doesn't own:

- the CloudWatch log groups of the stage's CDK helper Lambdas (`/aws/lambda/MediaIngestion-<stage>-*`), which Lambda creates on first run;
- deploy assets that no stack in the account and region references any more (files in the CDK bootstrap bucket and images in its ECR repository), with `cdk gc`. Assets of stacks that are still deployed stay.

If either step fails, destroy still succeeds and prints a warning. Don't run a destroy while another CDK app in the same account is mid-deploy: `cdk gc` could delete the assets it has just uploaded.

The `CDKToolkit` bootstrap stack stays; it is shared by every CDK app in the account.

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

### Run the API and Worker as Containers

The API and worker also build as container images: the same images a deployed stage runs (see [Architecture](architecture.md#container-images-appsapidockerfile-appsworkerdockerfile)). Use this to check the images or to reproduce a deployed setup. `pnpm dev` stays the everyday workflow.

The containers run against the same Postgres and Temporal containers and the same `dev` AWS stage. They read the apps' own `.env` files; compose only overrides the database and Temporal addresses (which differ inside the compose network) and the FFmpeg paths (the worker image has its own FFmpeg).

```bash
# 1. Stop pnpm dev first: the API container uses the same port, 3001.
# 2. Sign in to AWS on the host, as for pnpm dev.
aws sso login

# 3. Build the images and start everything. A one-off `migrate` container
#    applies pending migrations; the API starts only if it succeeds.
docker compose --profile apps up --build

# 4. In another terminal, start only the web app; it calls the API on :3001.
pnpm --filter @repo/web dev
```

- **AWS access.** Your AWS config file and SSO sign-in cache (`~/.aws/config` and `~/.aws/sso/`, never `~/.aws/credentials`) are mounted read-only into both containers, and each app assumes its own role from your sign-in, as with `pnpm dev`. No AWS keys are passed in. The mount defaults to `~/.aws`; set `AWS_CONFIG_DIR` if yours is elsewhere. When the sign-in expires, run `aws sso login` again on the host.
- **Plain `docker compose up`** (without `--profile apps`) still starts only Postgres and Temporal.
- **Migrations on their own:** `docker compose --profile apps run --rm migrate`. Outside compose, the API image runs them with `node dist/migrate.js` and `DATABASE_URL` set. The API never migrates on startup.
- **Stopping:** `docker compose --profile apps down` stops the app containers, Postgres and Temporal, and keeps their data volumes. The worker gets up to 60 seconds to finish an activity it is running.
- **Building one image directly:** `docker build -f apps/api/Dockerfile -t media-api .` (or `apps/worker/Dockerfile`), from the repository root. `.dockerignore` keeps `.env` files, `node_modules` and build output out of the build.

---

### Staging Stage (Deployed in AWS)

`staging` is the one stage that runs the whole system in AWS, at a public HTTPS address: the API and worker on ECS Fargate, RDS PostgreSQL, Temporal Cloud and a CloudFront distribution in front. It's for walkthroughs: deploy it, use it, destroy it. It holds test data only, and destroying it deletes the database with no snapshot.

Before the first deploy:

- **Sign in to AWS** as for `dev`, and **start Docker**: the deploy builds the API and worker images (the worker image is about 1.4 GB, so the first push takes a few minutes).
- **The Temporal Cloud API key** must be in Secrets Manager as `prod/temporal/api_key`, with the key in the JSON field `temporal_key`, in the stage's region. You create and own it; the stage only reads it, and destroying the stage leaves it. The namespace and its endpoint are in `infra/lib/config/stages.ts`.
- **Search attributes** must be registered on the Temporal Cloud namespace, once. You need the Namespace Admin permission. In the Cloud UI, edit the namespace and add these custom search attributes, with exactly these names and types:

  | Name                    | Type    |
  | ----------------------- | ------- |
  | `JobStatus`             | Keyword |
  | `FailedStep`            | Keyword |
  | `ReviewDecision`        | Keyword |
  | `HasVideo`              | Bool    |
  | `SourceHeight`          | Int     |
  | `SourceDurationSeconds` | Double  |

  Or with `tcld`: `tcld namespace search-attributes add --namespace <namespace> --search-attribute "JobStatus=Keyword" --search-attribute "FailedStep=Keyword" ...` ([reference](https://docs.temporal.io/cloud/tcld/namespace)). Without them the worker exits at startup, naming what's missing, and ECS rolls the deployment back. It can't tell Int from Double, so check those two by eye.

```bash
pnpm infra:deploy staging
```

The command checks Docker and the secret (without reading its value), builds the web app with `VITE_API_URL=/api`, runs `cdk deploy` without approval prompts, and prints the address (`https://<id>.cloudfront.net`). The first deploy takes about 15 minutes, most of it creating the database and the distribution. Then sign up at that address: staging has no development user.

- The web app is served at `/` and the API at `/api` (its routes, health check and refresh cookie all live under `/api`).
- Logs are in CloudWatch, in the groups `MediaIngestion-staging-AppsApiLogs…` (streams `api/...` and `migrate/...`) and `MediaIngestion-staging-AppsWorkerLogs…`. ECS service events show rollouts and rollbacks.
- Every new API task migrates the database first, in a `migrate` container; the API starts only if it succeeds.
- `pnpm infra:env` and `pnpm infra:check-access` are for the local stages only: staging's roles trust ECS tasks, not your sign-in.

**Cost:** about $2 to $3 per day while deployed (load balancer, two Fargate tasks, the database, public IPv4 addresses). Destroy it when you're done:

```bash
pnpm infra:destroy staging --force
```

Afterwards nothing the stage created remains: the stack, database, load balancer, distribution, network, its generated secrets, log groups and pushed images are gone. What stays is yours: the `prod/temporal/api_key` secret (about $0.40 per month) and the Temporal Cloud namespace. Delete the secret (and revoke the key in Temporal Cloud) once you no longer need staging.

## 4. Verifying Your Local Setup

1. **API health check:**
   ```bash
   curl http://localhost:3001/health
   # Expected: {"status":"ok"}
   ```
2. **Sign up and call a protected route** (any email; signing up again with the same email answers `409`, so sign in with `POST /auth/token` and the same body instead):

   **macOS / Linux:**

   ```bash
   TOKEN=$(curl -s -X POST http://localhost:3001/auth/sign-up \
     -H 'content-type: application/json' \
     -d '{"email":"ada@example.com","password":"correct horse battery"}' \
     | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')
   curl http://localhost:3001/auth/me -H "authorization: Bearer $TOKEN"
   # Expected: {"id":"<uuid>","email":"ada@example.com"}
   curl http://localhost:3001/jobs -H "authorization: Bearer $TOKEN"
   # Expected: {"jobs":[...]}
   curl -i http://localhost:3001/jobs
   # Expected: HTTP/1.1 401 Unauthorized
   ```

   **Windows (PowerShell):**

   ```powershell
   $res = Invoke-RestMethod -Method Post http://localhost:3001/auth/sign-up -ContentType 'application/json' -Body '{"email":"ada@example.com","password":"correct horse battery"}'
   $auth = @{ Authorization = "Bearer $($res.accessToken)" }
   Invoke-RestMethod http://localhost:3001/auth/me -Headers $auth
   Invoke-RestMethod http://localhost:3001/jobs -Headers $auth
   ```

   The access token expires after 15 minutes; sign in again for a new one.

3. **A job, its playlists and its review** (needs the `dev` stage, the worker, and a job: upload one as in the next step, or pick an id from `GET /jobs`):

   **macOS / Linux** (with `TOKEN` from above):

   ```bash
   JOB=<a job id>
   curl http://localhost:3001/jobs/$JOB -H "authorization: Bearer $TOKEN"
   # Expected: {"job":{"id":"...","status":"awaiting_review",...,"steps":[...10 steps...],
   #   "outputs":{"thumbnailUrl":"https://<media bucket>.s3...","preview":{...},"hlsMasterPath":"/jobs/<id>/hls/master.m3u8"}}}
   curl http://localhost:3001/jobs/$JOB/hls/master.m3u8 -H "authorization: Bearer $TOKEN"
   # Expected: #EXTM3U ... 360p/index.m3u8
   curl http://localhost:3001/jobs/$JOB/hls/360p/index.m3u8 -H "authorization: Bearer $TOKEN"
   # Expected: #EXTM3U ... each segment as a signed https://<media bucket>.s3... link
   curl -X POST http://localhost:3001/jobs/$JOB/review -H "authorization: Bearer $TOKEN" \
     -H 'content-type: application/json' -d '{"decision":"approve"}'
   # Expected: {"job":{...,"status":"succeeded",...,"review":{"decision":"approve","note":null,...}}}
   # Again: the same answer. With '{"decision":"reject","note":"No"}':
   #   {"statusCode":409,"message":"The job is not awaiting review",...}
   curl http://localhost:3001/ingestion/set-aside-events -H "authorization: Bearer $TOKEN"
   # Expected: {"count":0,"events":[],"move":null} when nothing was ever set aside
   curl -i -X POST http://localhost:3001/ingestion/set-aside-events/redrive -H "authorization: Bearer $TOKEN"
   # Expected: HTTP/1.1 202 Accepted (409 if a move is still running)
   ```

   To reject instead, send `{"decision":"reject","note":"Audio out of sync"}`; a rejection without a note gets `400`.

   To watch live job updates, keep the event stream open in a second terminal (`-N` turns off curl's buffering) and upload a file:

   ```bash
   curl -N http://localhost:3001/job-events -H "authorization: Bearer $TOKEN"
   # Expected: retry: 1000, then "event: job-changed / data: {"jobId":"...","parts":["job","steps"]}"
   # (at most one per job every 250 ms; "job" for the job itself, "steps" for its steps),
   # and ": heartbeat" every 15 s. The stream ends when the token expires (15 min).
   ```

   In PowerShell, use `curl.exe -N http://localhost:3001/job-events -H "authorization: $($auth.Authorization)"` (`Invoke-WebRequest` waits for the whole response, which never ends).

   **Windows (PowerShell)** (with `$auth` from above):

   ```powershell
   $job = '<a job id>'
   (Invoke-RestMethod http://localhost:3001/jobs/$job -Headers $auth).job | Select-Object status, outputs
   (Invoke-RestMethod http://localhost:3001/jobs/$job -Headers $auth).job.steps | Format-Table name, status, attempt, progress
   Invoke-RestMethod http://localhost:3001/jobs/$job/hls/master.m3u8 -Headers $auth
   Invoke-RestMethod http://localhost:3001/jobs/$job/hls/360p/index.m3u8 -Headers $auth
   (Invoke-RestMethod -Method Post http://localhost:3001/jobs/$job/review -Headers $auth -ContentType 'application/json' -Body '{"decision":"approve"}').job | Select-Object status, review
   Invoke-RestMethod http://localhost:3001/ingestion/set-aside-events -Headers $auth
   Invoke-WebRequest -Method Post http://localhost:3001/ingestion/set-aside-events/redrive -Headers $auth | Select-Object StatusCode
   ```

4. **Upload walkthrough in the browser** (needs the `dev` stage deployed and the worker running):
   - Open `http://localhost:3000/jobs`. Signed out, you land on the sign-in page; follow **Sign up**, create an account, and you are taken back to the jobs page with your email in the header.
   - Upload `test-fixtures/media/clip.mp4`. The job appears as `queued`, then `running`, and within a few seconds reaches `awaiting review` with its duration, resolution and codecs, without a reload. Its outputs are in the media bucket (see [Inspect resources](#inspect-resources)), and the run shows in the Temporal UI with `createPreview` and `createHlsRendition` on the `media-processing-transcode` queue.
   - Click the job's filename to open its page, quickly enough to catch it running. The graph shows the ten steps from **Store source** to **QC review**; their statuses change as the steps finish, without a reload. For `clip.mp4` (320x240) the 720p and 1080p renditions are `skipped`, and the steps that ran show how long they took.
   - Once the job is `awaiting review`, the **Review** panel holds the outputs: the HLS stream, the preview and the thumbnail. Play the stream and the preview. In the browser's network panel the playlists come from `localhost:3001` with an `Authorization` header, and the segments, preview and thumbnail come straight from the media bucket without one.
   - Click **Reject** with an empty note: the form asks for a note and sends nothing. Then **Approve**: the job becomes `succeeded`, and the page shows the approval and when it was made. (Rejecting with a note ends a job `rejected` and shows the note.)
   - Open **Set-aside events** in the header. With nothing set aside, it says so and offers no action. When events are listed, **Move back for handling** hands them all to ingestion again; the page shows the move running, then that none are set aside. The count and the moved number are approximate and can lag by a few seconds.
   - Reload the page: you stay signed in (the refresh cookie gets a new access token) and the job is still there (kept in PostgreSQL).
   - **Sign out**, then reload or open `/jobs`: you get the sign-in page.

---

## 5. Running Playwright E2E Tests Locally

The suite runs against the `e2e` AWS stage, so deploy it once (`pnpm infra:deploy e2e`) and sign in before running it. Full steps, and how the suite isolates itself from dev, are in [`docs/testing.md`](testing.md#running-e2e-tests-locally).

```bash
pnpm build
pnpm test:e2e
```

> **Note:** The suite never touches your dev servers, dev data or the `dev` stage. It creates and migrates its own database (`app_db_test`), starts its own API on `:3101`, web app on `:3100` and worker, and uses the `e2e` stage's buckets, queue and roles, so it can run while `pnpm dev` is up.

---

## 6. Troubleshooting

| Symptom                                                                                                                                      | Cause & Fix                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API exits with `DEV_USER_EMAIL and DEV_USER_PASSWORD must not be set in production`                                                          | `NODE_ENV=production` with a development user configured. Empty both `DEV_USER_*` settings, or set `NODE_ENV=development` if this is a local run (see [Development user](#development-user)).                                                                                              |
| API exits with `Set both DEV_USER_EMAIL and DEV_USER_PASSWORD, or neither`                                                                   | Only one of the two is filled in `apps/api/.env`. Fill in both, or empty both.                                                                                                                                                                                                             |
| API exits at startup with `relation "users" does not exist`                                                                                  | The development user is configured but migrations haven't been applied. Run `pnpm db:migrate`, then restart the API.                                                                                                                                                                       |
| Sign-in form is empty in `pnpm dev`                                                                                                          | `apps/web/.env.development.local` is missing or its `VITE_DEV_USER_*` values are empty. Fill them in and restart the web dev server (Vite reads env files only at startup).                                                                                                                |
| Pre-filled sign-in answers `Email or password is wrong`                                                                                      | The web and API passwords differ, or the account was created earlier with another password (it is never updated). Make the two files match, then delete the user and restart the API (see [Development user](#development-user)).                                                          |
| `ECONNREFUSED 127.0.0.1:5433`                                                                                                                | PostgreSQL container is not running. Run `docker compose up -d` and verify `docker compose ps`.                                                                                                                                                                                            |
| `connect ECONNREFUSED` on port `7233`                                                                                                        | The Temporal container is not running or not healthy yet. Run `docker compose up -d --wait` and check `docker compose logs temporal`.                                                                                                                                                      |
| `Token has expired`, `The SSO session associated with this profile has expired`, or `Could not load credentials from any providers`          | Your SSO session ended. Run `aws sso login` (with `--profile` if needed) and restart `pnpm dev`. The e2e suite reports this as `Sign in to AWS: aws sso login`.                                                                                                                            |
| API or worker exits with an env validation error for `INGEST_BUCKET`, `INGEST_QUEUE_URL`, `INGEST_DLQ_URL`, `MEDIA_BUCKET` or `AWS_ROLE_ARN` | The dev stage is not deployed or its outputs were never synced. Run `pnpm infra:deploy dev` (or `pnpm infra:env dev` if it is deployed).                                                                                                                                                   |
| `NoSuchBucket`, `AWS.SimpleQueueService.NonExistentQueue`, or `No outputs for MediaIngestion-dev in infra/cdk-outputs.json`                  | The stage was destroyed or never deployed. Run `pnpm infra:deploy <stage>`. The e2e suite reports this as `Deploy the e2e stage: pnpm infra:deploy e2e`.                                                                                                                                   |
| `AccessDenied` from S3 or SQS in the app logs                                                                                                | The app's role does not allow that action, or `AWS_ROLE_ARN` points at another stage's role. Run `pnpm infra:env dev`, then `pnpm infra:check-access dev` to see which actions fail.                                                                                                       |
| Browser upload fails with a CORS error                                                                                                       | The web app is not on the stage's allowed origin. Open `http://localhost:3000` exactly (not `127.0.0.1`).                                                                                                                                                                                  |
| `cdk deploy` fails with `SSM parameter /cdk-bootstrap/... not found` or `Has the environment been bootstrapped?`                             | Bootstrap the account once (see [Bootstrap the account](#bootstrap-the-account-once-per-account-and-region)).                                                                                                                                                                              |
| Worker exits with `ffprobe not found` or `ffmpeg not found`                                                                                  | Install FFmpeg (see Prerequisites) and open a new terminal, or set `FFPROBE_PATH` / `FFMPEG_PATH` in `apps/worker/.env` to the full path.                                                                                                                                                  |
| A job stays `running` after its run was terminated in the Temporal UI                                                                        | Expected for a few minutes: the reconciler picks up jobs untouched for 2 minutes, every `RECONCILE_INTERVAL`. It then shows `failed` with `Processing ended unexpectedly`. If it never does, check the worker is running and the `reconcile-jobs-media-processing` Schedule is not paused. |
| Temporal logs `unable to open database file (14)`                                                                                            | The Temporal data volume is not writable by the container's non-root `temporal` user. Keep the volume mounted at `/home/temporal` (as in `docker-compose.yml`), then recreate it with the "Wipe Temporal history only" steps.                                                              |
| Worker exits with `Temporal namespace "…" is missing search attributes`                                                                      | Locally, recreate the container: `docker compose up -d --wait --force-recreate temporal` (history is kept). On Temporal Cloud, register them (see [Staging Stage](#staging-stage-deployed-in-aws)).                                                                                        |
| API exits with an env validation error for `JWT_SECRET`                                                                                      | `JWT_SECRET` is missing or shorter than 32 bytes. Generate one (see [Auth settings](#auth-settings-appsapienv)) and put it in `apps/api/.env`.                                                                                                                                             |
| `401 Unauthorized` from `/jobs`, `/uploads` or `/auth/me`                                                                                    | No `Authorization: Bearer <token>` header, or the token expired (15 minutes), was signed with an older `JWT_SECRET`, or belongs to a user that no longer exists (for example after a database reset). Sign in again.                                                                       |
| `401` from `POST /auth/token/refresh`                                                                                                        | No refresh cookie (the browser drops `Secure` cookies on plain-HTTP hosts other than `localhost`: see `COOKIE_SECURE`), the sign-in is older than 7 days, or a used refresh token was replayed and the sign-in was revoked.                                                                |
| `403 Forbidden` on a `POST`                                                                                                                  | The request came from a browser page on an origin other than `CORS_ORIGIN`. Open the web app at exactly `http://localhost:3000`, or update `CORS_ORIGIN` in `apps/api/.env` if you changed the web port.                                                                                   |
| `429 Too Many Requests`                                                                                                                      | Five sign-in or sign-up attempts for one email within 15 minutes, or more than `THROTTLE_LIMIT` requests per minute. Wait, or restart the API (the counters are in memory).                                                                                                                |
| `relation "jobs" does not exist`                                                                                                             | Migrations haven't been applied yet. Run `pnpm db:migrate`.                                                                                                                                                                                                                                |
| Port `3000`, `3001`, or `5433` already in use                                                                                                | Stop the conflicting local process, or change `POSTGRES_PORT` / `API_PORT` in your `.env` files (and update `DATABASE_URL`, `VITE_API_URL`, `CORS_ORIGIN`).                                                                                                                                |
| `pnpm infra:deploy staging` stops with `The Temporal API key secret prod/temporal/api_key does not exist`                                    | Create the secret in Secrets Manager in the stage's region, with the key in the JSON field `temporal_key` (see [Staging Stage](#staging-stage-deployed-in-aws)).                                                                                                                           |
| Staging deploy waits, then reports that the API service rolled back                                                                          | A new API task never got healthy. Check the API log group: the `migrate/...` stream for a failed migration, the `api/...` stream for a startup error. ECS service events say why tasks stopped.                                                                                            |
| Staging worker keeps restarting with `Request unauthorized` from Temporal                                                                    | The API key is wrong or expired, or was created less than a few minutes ago. Fix the secret's value, then force a new deployment of the worker service.                                                                                                                                    |
| TypeScript complains about missing exports from `@repo/contracts` or `@repo/db`                                                              | Clean and rebuild workspace outputs: `pnpm clean && pnpm build`.                                                                                                                                                                                                                           |

---

## 7. Common Root Commands

| Command             | Description                                                           |
| ------------------- | --------------------------------------------------------------------- |
| `pnpm dev`          | Start all workspaces in watch/dev mode                                |
| `pnpm build`        | Build all packages and apps via Turborepo                             |
| `pnpm lint`         | Run type-aware Oxlint across all workspaces                           |
| `pnpm format`       | Format project files with Oxfmt                                       |
| `pnpm format:check` | Check formatting with Oxfmt (or `pnpm turbo format:check`)            |
| `pnpm typecheck`    | Run TypeScript typechecking across all workspaces                     |
| `pnpm test`         | Run Vitest unit tests across workspaces                               |
| `pnpm db:generate`  | Generate a new Drizzle SQL migration from `packages/db/src/schema.ts` |
| `pnpm db:migrate`   | Apply pending Drizzle migrations to PostgreSQL                        |
| `pnpm db:push`      | Push schema directly to PostgreSQL (dev prototyping only)             |
| `pnpm test:e2e`     | Run the Playwright E2E test suite                                     |
| `pnpm docs:check`   | Check the snippets, links and paths in the Markdown docs              |
| `pnpm clean`        | Remove build artifacts across all workspaces                          |
