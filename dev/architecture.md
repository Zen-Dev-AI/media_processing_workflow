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
├── infra/                   # @repo/infra — AWS CDK app: S3, SQS and app roles per stage (dev, e2e)
├── dev/                     # Developer docs: setup, running, testing, conventions
├── system-design/           # System design docs: domain, data flows, tradeoffs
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
5. **Temporal workflow code (`apps/worker/src/workflows/`) imports only `@temporalio/workflow` and type-only imports.** See below.
6. **External services sit behind interfaces** bound to a DI token (storage, upload events, media probing). Services and activities depend on the interface, never on the AWS SDK or a CLI directly. See [Media ingestion](#media-ingestion-event-driven).

## Authentication

Every API route requires a signed-in user unless it is marked `@Public()`. Sign-up is open; there are no roles yet, so every signed-in user sees every job. The decisions behind this are in `openspec/changes/add-authentication/design.md` (archived under `openspec/changes/archive/` once the change is done).

```text
 web app (:3000)                                   api (:3001)
 ---------------                                   -----------
 POST /auth/sign-up | /auth/token  {email, pw} --> 201/200 {accessToken, expiresIn, user}
                                                   + Set-Cookie: __Secure-media-refresh (HttpOnly,
                                                     Secure, SameSite=Strict, Path=/auth/token, 7 days)
 keeps accessToken in memory only

 GET /jobs[/:id], POST /uploads, GET /auth/me, ...
   Authorization: Bearer <accessToken>     ----->  global guard: valid JWT + user exists, else 401

 on 401 (token expired, every 15 min):
 POST /auth/token/refresh  (cookie)        ----->  200 new accessToken + rotated cookie
                                                   (a reused cookie revokes the whole sign-in: 401)
 sign out:
 POST /auth/token/revoke   (cookie)        ----->  204, sign-in revoked, cookie cleared
```

- **Module:** `apps/api/src/auth/` wraps the first-party `@nestjs/authentication` package. `AuthModule` configures it from env (`JWT_*`, `ACCESS_TOKEN_TTL`, `REFRESH_TOKEN_TTL`); the package registers a global guard. `JwtAuthProvider` checks the bearer token and loads the user, `AuthController` serves the `/auth/*` routes, and `RefreshCookie` sets, reads and clears the cookie.
- **Tokens:** access tokens are HS256 JWTs signed with `JWT_SECRET` (15 minutes, issuer `media-api`, audience `media-web`). Refresh tokens are opaque, single-use and rotate on every refresh; a sign-in lasts at most `REFRESH_TOKEN_TTL` (7 days) however often it refreshes. The refresh token never appears in a response body, and only the `/auth/token/*` routes receive or read the cookie.
- **Public routes:** `GET /health`, `GET /health/ready`, `POST /auth/sign-up`, `POST /auth/token`, `POST /auth/token/refresh`, `POST /auth/token/revoke`.
- **Browser protections** (`apps/api/src/http-security.ts`, used by `main.ts`): a browser `POST`/`PUT`/`PATCH`/`DELETE` from any origin other than `CORS_ORIGIN` gets `403` (`app.enableCsrfProtection`); requests without `Origin` (curl, scripts) pass.
- **Rate limits** (`apps/api/src/throttling/`): 5 sign-in or sign-up requests per 15 minutes per email and IP, and `THROTTLE_LIMIT` requests per minute per IP on every route; both answer `429`. Counters live in the API's memory. The IP is the visitor's own on staging too: `TRUSTED_PROXY_HOPS` says how many proxies to look behind (2 there: CloudFront and the load balancer; 0 locally).
- **Tables** (`packages/db/src/schema.ts`):
  - `users`: `id` (uuid), `email` (stored trimmed, NFC-normalized and lower-cased; unique), `password_hash` (scrypt, via the package's `PasswordHasher`), `created_at`. Only the sign-in lookup reads the hash.
  - `refresh_tokens`: one row per issued token, keyed by the token's SHA-256 (never the token). `family_id` groups the tokens of one sign-in; `used_at`, `revoked` and `family_expires_at` decide whether it can be spent. `user_id` references `users` with cascade delete. `DrizzleRefreshTokenStore` spends and revokes with single conditional `UPDATE`s, so two simultaneous refreshes cannot both win.

## Media Ingestion (Event-Driven)

Jobs are not created by an API call. A browser uploads a file straight to object storage, and the finished upload creates the job through an event. Each hop is a producer and a consumer joined by a queue:

```text
   PRODUCER                     QUEUE                         CONSUMER
   --------                     -----                         --------
   browser                      (none: one HTTP call)         api  POST /uploads
     reserves a job id and gets a signed POST policy for <ingest bucket>/uploads/<jobId>
     (signed as ApiRole)

   browser  --signed POST-->    S3 ingest bucket (AWS stage)
                                  (landing; objects expire after 1 day)

   S3 ingest bucket             SQS ingest queue              api  IngestionModule (ApiRole)
     s3:ObjectCreated:*           (DLQ after 10 receives)       - HEAD the upload
                                                                - insert job ... ON CONFLICT DO NOTHING
                                                                - start processJob (workflow ID = job id)

   api                          Temporal task queue           worker  processJob (WorkerRole)
     starts the workflow          "media-processing"            promote -> probe -> outputs -> review gate
     (local dev server)                                         (see Processing Pipeline below)

   worker activities  --guarded UPDATEs-->  Postgres "jobs"  <--  api GET /jobs  <--  browser (polls every 2 s)
```

Activities and API services run their own Drizzle queries; a guarded write has one owner, and a write that both apps need belongs in a shared package (see "Data access" in `AGENTS.md`).

- **At-least-once delivery.** SQS can deliver an event more than once, so creating a job is idempotent (the job id comes from the object key), and Temporal rejects a second run with the same workflow ID.
- **Retries go through the queue.** If the workflow cannot be started, the consumer leaves the message on the queue; SQS delivers it again after the visibility timeout. After `INGESTION_MAX_START_ATTEMPTS` deliveries the job is marked `failed` (`Could not start processing`).
- **Two buckets.** The ingest bucket is a landing zone that cleans itself up; the workflow's first step promotes the file into the media bucket, which keeps it.
- **Real AWS in dev and e2e.** The apps run locally, but S3 and SQS come from an AWS stage (see below). The same code will run on a deployed stage; only env config differs.

| Interface                                                         | App    | Implementation                | In unit tests                                      |
| ----------------------------------------------------------------- | ------ | ----------------------------- | -------------------------------------------------- |
| `UploadStorage` (sign uploads, HEAD finished ones)                | api    | `S3UploadStorage`             | fake, or `S3Client` with stubbed `send`            |
| `UploadEventSource` (deliver upload events)                       | api    | `SqsUploadEventSource`        | fake                                               |
| `MediaStorage` (promote a source, signed read URL, store outputs) | worker | `S3MediaStorage`              | `S3Client` with stubbed `send`                     |
| `MediaProbe` (read media metadata)                                | worker | `FfprobeMediaProbe`           | recorded JSON, real ffprobe on a local HTTP server |
| `MediaTranscoder` (thumbnail, preview, HLS rendition)             | worker | `FfmpegMediaTranscoder`       | fake, real ffmpeg on a local HTTP server           |
| `SpeechTranscriber` (start, describe and delete a transcription)  | worker | `TranscribeSpeechTranscriber` | fake, or `TranscribeClient` with stubbed `send`    |

### AWS stages (`infra/`)

`@repo/infra` is a CDK app with one stack class, `MediaIngestionStack`, deployed once per stage: `MediaIngestion-dev` (web origin `http://localhost:3000`), `MediaIngestion-e2e` (`http://localhost:3100`) and `MediaIngestion-staging` (its CloudFront address; see [Staging stage](#staging-stage-deployed)). Each stack holds:

- the ingest bucket (private, TLS-only, CORS `POST` from the stage's web origin, uploads expire after a day), its event queue and a dead-letter queue;
- the media bucket (private, TLS-only);
- the analysis events queue with its dead-letter queue, and the EventBridge rule that feeds it this stage's Transcribe events;
- `ApiRole` and `WorkerRole`, each with an inline policy listing exactly what that app may do (the API signs and inspects `uploads/`, reads the queue, reads job outputs under `jobs/*/outputs/` and inspects and redrives the dead-letter queue; the worker reads and removes `uploads/`, writes and reads `jobs/`, runs this stage's Transcribe jobs and reads the analysis queue). The media bucket allows `GET` from the stage's web origin, so the browser can play the outputs through signed URLs.

Names are generated by CloudFormation and reach the apps as stack outputs (`infra/cdk-outputs.json`, git-ignored): `pnpm infra:env dev` writes them into the apps' `.env` files, and the e2e suite reads them directly. Everything is disposable: `pnpm infra:destroy <stage>` empties and deletes the buckets.

The apps assume their role in code: the S3 and SQS clients use `fromTemporaryCredentials` with `AWS_ROLE_ARN`, chained from the developer's SSO profile (`AWS_PROFILE`). Without `AWS_ROLE_ARN` they use the default credential chain, which is how a staging task picks up its task role.

```text
infra/
├── bin/app.ts                 # the stack of the stage named by -c stage= (dev and e2e by default)
├── lib/config/                # stages: local web origins, staging's Temporal Cloud settings
├── lib/constructs/            # PrivateBucket, UploadIngestion, AppRoles, key prefixes;
│                              # staging: StageNetwork, ApiLoadBalancer, WebDistribution,
│                              # StageDatabase, AppServices
├── lib/stacks/                # MediaIngestionStack: composes the constructs, emits outputs
├── scripts/                   # deploy/destroy (with cleanup), env sync, live access check
└── test/                      # template assertion tests (not co-located, CDK convention)
```

### Staging stage (deployed)

`MediaIngestion-staging` adds the parts that run the apps in AWS (`openspec/changes/add-staging-stage/design.md`):

```text
browser ──HTTPS──► CloudFront (https://<id>.cloudfront.net)
                    ├─ /*      ──► S3 web bucket (origin access control; SPA rewrite to /index.html)
                    └─ /api/*  ──HTTP──► Application Load Balancer (public subnets, CloudFront IPs only)
                                           └──► API task (Fargate, :3001) ──► RDS PostgreSQL (isolated subnets)
                                                                          ──► Temporal Cloud (TLS + API key)
                                         worker task (Fargate) ───────────────► RDS, Temporal Cloud, S3
```

- **One address:** CloudFront serves the web app and, under `/api`, the API. The web build calls `/api` on its own origin, and the API runs with `API_BASE_PATH=api`, so routes, the health check and the refresh cookie's path all carry the prefix.
- **Network:** a VPC with public and isolated subnets and no NAT gateway. The tasks have public IPs for reaching Temporal Cloud and AWS APIs; security groups admit only the load balancer to the API and nothing to the worker. The load balancer admits only CloudFront's managed prefix list.
- **Secrets:** ECS resolves them when a task starts, from Secrets Manager references in the task definitions: the Temporal API key from the developer's `prod/temporal/api_key`, the JWT secret and the database credentials from secrets the stack generates. The database arrives as separate fields (`DATABASE_HOST`, ...), which `@repo/db`'s `resolveDatabaseUrl` turns into a URL with `sslmode=require`.
- **Migrations:** the API task has a non-essential `migrate` container (the API image, `node dist/migrate.js`). The `api` container depends on it with condition `SUCCESS`, so a new API task serves only after the database is migrated, and a failed migration stops the rollout (the circuit breaker rolls back). There's one API task, so migrations never overlap.
- **Roles:** the same `ApiRole` and `WorkerRole` permissions as the local stages, trusted by ECS tasks of the account instead of the developer's sign-in.
- **Removal:** everything has a delete policy (no retained resources or snapshots), and `pnpm infra:destroy` also deletes helper Lambda log groups and unused deploy assets.

### Shutdown order

Nest calls every `onModuleDestroy` hook before any `onApplicationShutdown` hook. Long-running work (the SQS consumer) stops in `onModuleDestroy`, and connections (Postgres, Temporal, AWS clients) close in `onApplicationShutdown`, so in-flight work never loses its connections.

## Processing Pipeline

Every job runs the same 10 steps. `processJob` runs them as a graph:

```text
promote --> probe --+--> thumbnail ---------------------------+
                    +--> preview --+--------------------------+--> qc_review
                    |              +--> captions -------------+
                    +--> hls_360p --+                         |   (waits for a person)
                    +--> hls_720p --+--> hls_playlist --------+
                    +--> hls_1080p -+
```

- **Steps that do not apply are skipped.** An audio-only source gets only `preview` (AAC audio in an MP4 file). A video skips renditions taller than itself, except 360p, which always runs (`planOutputs` in `workflows/plan.ts`).
- **A failed output step does not stop the others.** The job fails only once every output step has ended, with the first failed step's message in step order: `preview: Transcoding failed`. `qc_review` is then skipped. `captions` is the exception: it's an analysis step, so its failure is recorded and the job still goes to review.
- **Step records.** `markRunning` inserts one `job_steps` row per step, all `pending`. Each activity records the attempts of its own step (`StepRecorder`): `running` with the attempt number, and the attempt's error message. Both are best effort: with Postgres down, the work goes on without them. The workflow records `succeeded` (`markStepSucceeded`) once the activity has completed, with unlimited retries, so an outage never repeats finished work. Transcodes record progress (0–100) at most every 2 seconds. Every step write is guarded: steps that are final, or whose job is final, never change.
- **Outputs** land in the media bucket under `jobs/<jobId>/outputs/`: `thumbnail.jpg`, `preview.mp4` (AAC audio only, for an audio source), and `hls/<rendition>/index.m3u8` with its `segment_00000.ts` files, plus `hls/master.m3u8` listing the renditions that were made. `captions.vtt` holds the captions.

### Captions: waiting for a managed service

The `captions` step has Amazon Transcribe turn the preview's speech into WebVTT. The service takes seconds to minutes, so no activity waits for it: one starts the job, the workflow sleeps, and an event wakes it (`openspec/changes/archive/2026-12-23-add-captions/design.md`).

```text
 startCaptions --StartTranscriptionJob--> Transcribe  (reads outputs/preview.mp4, writes analysis/transcribe/)
                                              | "Transcribe Job State Change"
                                              v
                              EventBridge rule (job names starting "<stack name>-")
                                              v
                              analysis events queue (SQS; DLQ after 5 receives)
                                              v
 processJob <--signal analysisJobEnded-- AnalysisEventsConsumer (worker)
     |
     +--> finishCaptions: copy to outputs/captions.vtt
     +--> markStepSucceeded: store the language
     +--> removeCaptionsJob: delete the Transcribe job
```

- **A lost event costs time, not the job.** EventBridge delivery is best-effort, so every 10 minutes without a signal the workflow runs `checkCaptions`. After an hour the step fails with `Timed out`.
- **The worker can be down.** The event waits in SQS and the wait itself is workflow state in Temporal, so the step carries on when a worker is back.
- **Skipped** when the source has no audio or is over an hour long, when the preview failed, or with `CAPTIONS_ENABLED=false`.
- **In the players:** a `<track>` in both video players, off until chosen. Browsers draw captions only over a picture, so an audio file shows the current line under its player instead.

### Two task queues

| Queue                                                         | Runs                                                                                | Concurrency                         |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------- |
| `media-processing` (`TEMPORAL_TASK_QUEUE`)                    | workflows, status writes, promote, probe, thumbnail, playlist, captions, reconciler | SDK default                         |
| `media-processing-transcode` (derived: `-transcode` appended) | `createPreview`, `createHlsRendition`                                               | `TRANSCODE_CONCURRENCY` (default 2) |

Transcodes are slow and CPU-heavy, so they get their own queue and a small limit: ten uploads at once queue their transcodes instead of starting forty ffmpeg processes. They heartbeat up to once a second while bytes or frames move, through the download, the transcode and the upload, so a crashed worker or a stuck step is noticed within a minute (`heartbeatTimeout`) rather than at the hour-long `startToCloseTimeout`. The thumbnail runs on the main queue and heartbeats on a timer, with a 30-second timeout.

### Job detail, signed links and HLS playlists (`apps/api/src/jobs/`)

| Route                                     | Answers                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /jobs/:id`                           | The job, its step records in step order, and output links (only for outputs whose step succeeded) |
| `GET /jobs/:id/hls/master.m3u8`           | The stored master playlist, unchanged                                                             |
| `GET /jobs/:id/hls/:rendition/index.m3u8` | The rendition playlist with every segment line replaced by a signed link                          |
| `POST /jobs/:id/review`                   | Approves or rejects the job (see Review gate); answers with the job                               |

- **Signed links.** The browser fetches outputs straight from S3, never through the API. The thumbnail and preview links in `GET /jobs/:id` are GET links signed for one hour by `OutputStorage` (`S3OutputStorage`, as ApiRole, which may read only `jobs/*/outputs/*`). A link works only while its signer may read the object, which is why ApiRole has `ReadJobOutputs`.
- **Why the API rewrites playlists.** A signed link covers one object. A player resolves the segment names in a playlist relative to the playlist's own URL and loses the signature, so a signed playlist link alone cannot play. The API therefore serves the playlists itself: the master playlist's relative entries (`360p/index.m3u8`) resolve to the rendition route, and the rendition route returns each segment as its own signed link. Segment bytes still come straight from S3. Playlists are sent with `Cache-Control: no-store` because they contain short-lived links.
- **404 from the step records.** The playlist routes answer 404 unless `hls_playlist` and the asked rendition succeeded. The check reads Postgres, not S3, so ApiRole needs no `s3:ListBucket`.
- **Unknown and malformed ids** both get 404, so the API does not reveal which ids are well-formed.

### Review gate

When the outputs are ready the job becomes `awaiting_review` and the run waits, with no deadline, for a `submitReview` Workflow Update carrying `approve` or `reject` (a reject needs a note). The Update's validator refuses a decision before the outputs are ready or after one was accepted (`NotAwaitingReview`) and a rejection without a note (`NoteRequired`), so a refused Update never reaches the workflow's history. Approval ends the job `succeeded`; rejection ends it `rejected` and completes the run (a rejection is a decision, not an error).

`POST /jobs/:id/review` validates the body (`ReviewRequestSchema`), then `JobReviewer` sends the Update with the signed-in user's id and waits (10 s at most) until the workflow has recorded the decision, so the response is the workflow's own answer:

| Outcome                                                        | Response                                          |
| -------------------------------------------------------------- | ------------------------------------------------- |
| Recorded                                                       | `200` with the job, now `succeeded` or `rejected` |
| Body invalid, or a rejection without a note                    | `400`                                             |
| Unknown job                                                    | `404`                                             |
| Refused: not awaiting review, or the run has already completed | `409 The job is not awaiting review`              |
| Temporal unreachable or too slow                               | `503 Could not record the review, try again`      |

### Set-aside events (`apps/api/src/set-aside-events/`)

An upload event that fails on every attempt (10 receives) is moved by SQS to the dead-letter queue: it is set aside, not lost. The API can show and redrive them:

```text
 GET /ingestion/set-aside-events          GetQueueAttributes (count)
                                          ReceiveMessage, VisibilityTimeout=0, never deleted (peek, up to 10)
                                          ListMessageMoveTasks (latest move)
                                          --> { count, events[{ messageId, uploadKey, firstReceivedAt, receiveCount }], move }

 POST /ingestion/set-aside-events/redrive StartMessageMoveTask  DLQ --> upload event queue (both named)
                                          --> 202, or 409 while a move is running
                                          the consumer then handles each event as a new delivery
```

- **Looking without taking.** Receiving with a zero visibility timeout leaves each message visible, so listing changes nothing about how it is handled later. One receive can return the same message more than once, so the list is de-duplicated by message id. Each look still raises the message's receive count, so the count shown includes views.
- **SQS's own redrive.** A message move task moves every message back, at SQS's pace, and reports its progress; the API only starts it and reads its status. Both queues are named explicitly: without a destination, SQS returns messages to the queue they came from and fails for messages put on the DLQ directly. Queue ARNs are derived from the queue URLs.
- **Idempotent consumer.** Redriven events reach the normal consumer, which creates at most one job per upload, so a redrive after an outage creates the missing jobs and changes nothing else.
- **Approximate counts.** SQS's message count lags a few seconds behind new arrivals, so a just-set-aside event may be missing from the listing for a moment.
- **A move can miss a new event.** SQS decides what a move covers from that count when the move starts, so a move started seconds after an event arrived can complete with 0 moved. The page shows "Moving events back" for up to a minute after starting a move, then the latest move's result, and offers the action again while events remain.

### Reconciler

Status writes retry until they succeed, so a database outage only delays them. What is left is a run that ended from outside: terminated, reset or timed out in the Temporal UI. A Temporal Schedule, `reconcile-jobs-<task queue>` (one per task queue, so the e2e suite's worker never takes over dev's), starts the `reconcileJobs` workflow every `RECONCILE_INTERVAL` (default `2m`). It lists open jobs (`queued`, `running`, `awaiting_review`) untouched for 2 minutes and describes each one's run:

| Run status                             | Job becomes                                           |
| -------------------------------------- | ----------------------------------------------------- |
| `RUNNING`, or no run                   | unchanged (a job waiting for review is never touched) |
| `COMPLETED`                            | `succeeded` or `rejected`, from the run's result      |
| `FAILED`                               | `failed` with the run's failure message               |
| `TERMINATED`, `TIMED_OUT`, `CANCELLED` | `failed` with `Processing ended unexpectedly`         |

Its `running` steps then fail with the same message, and its `pending` steps are skipped. The worker creates the Schedule at startup, or updates it if it exists; it shows under **Schedules** in the Temporal UI.

## Live Job Updates (`apps/api/src/job-events/`)

The jobs page and the job page learn about changes from a server-sent event stream instead of polling:

```text
worker / API write          Postgres                  API instance               browser
jobs, job_steps   ------>  trigger: pg_notify  ---->  PostgresJobChangeFeed  -->  GET /job-events
(any code path)            ('job_changed',            (one LISTEN connection)    (one per tab)
                            'job:<id>' or              JobEventStreams             |
                            'steps:<id>')              (250 ms batches)            v
                                                                    refetch GET /jobs/:id, and
                                                                    GET /jobs for "job" changes
```

- **Triggers announce every change.** Migration `0005_notify_job_changed.sql` adds `AFTER INSERT OR UPDATE` triggers on `jobs` and `job_steps`; since `0006_notify_job_changed_parts.sql` they send `job:<id>` or `steps:<job id>` on the `job_changed` channel, so listeners know which table changed. No application code sends notifications, so no write site can forget to. Postgres sends them only when the transaction commits, and drops duplicates within one transaction.
- **One listener per API instance.** `PostgresJobChangeFeed` listens over one dedicated connection (`createNotificationListener()` in `@repo/db`). Every instance hears every change, so a browser can be connected to any instance.
- **Batched before fan-out.** Steps record progress every 2 s while transcoding, so changes come in bursts. `JobEventStreams` batches the feed once per instance: the first change opens a 250 ms window; when it closes, each changed job is written once with its parts combined, as one write to every open stream. A fixed window (not restarted by each change) keeps steady progress flowing out every 250 ms. `resync` skips the window.
- **The stream.** `GET /job-events` (signed in, bearer token) sends:
  - `event: job-changed` with `{"jobId": ..., "parts": [...]}`: `"job"` when the job itself changed (the fields the jobs list shows), `"steps"` when its steps changed, progress included;
  - `event: resync` when the listener has reconnected, since notifications sent while it was disconnected are lost;
  - a `: heartbeat` comment every `JOB_EVENTS_HEARTBEAT_MS`, so idle proxies keep the connection open.
- **Events are invalidations.** They carry only the id and the parts; pages refetch through the normal endpoints, so signed links and access rules stay in one place. A job page refetches its job for either part; the jobs list refetches only for `"job"`, since it shows no step fields.
- **Limits.** A stream ends when the access token it was opened with expires; the client refreshes and reconnects. Each instance accepts `JOB_EVENTS_MAX_STREAMS` open streams and answers 503 beyond that.
- **Later, on AWS:** the listener needs a direct database connection (RDS Proxy pins `LISTEN` sessions), the heartbeat (15 s) must stay under the load balancer's idle timeout (60 s by default), and any response compression must skip `text/event-stream`.

## Temporal Worker (`apps/worker`)

The worker is a NestJS application context (DI, config, pino logging, no HTTP server). `TemporalWorkerService` connects to Temporal on bootstrap, runs one Temporal worker per task queue (see Two task queues), creates or updates its `reconcile-jobs-<task queue>` Schedule, and stops the workers when Nest shuts down (Nest owns signal handling; the Temporal SDK's own signal handlers are disabled). A separate Temporal client (`TemporalClientModule`) serves the Schedule and the reconciler.

- **Startup:** `FfprobeMediaProbe` and `FfmpegMediaTranscoder` run `ffprobe -version` and `ffmpeg -version` on bootstrap, before the workers start polling. If either is missing, the worker exits with `ffprobe not found at "<path>": install FFmpeg or set FFPROBE_PATH` (or the `ffmpeg` / `FFMPEG_PATH` equivalent). It also exits if the namespace lacks a job search attribute, naming each one.
- **Search attributes:** `processJob` indexes each job's status, failed step, review decision and media facts on its run, and labels the run and every activity, so a job can be found and read in Temporal ([Find a job](./temporal-ui-tour.md#find-a-job)). Postgres stays the record. The names and types are in `@repo/contracts/workflow-attributes`.
- **Shutdown:** the Temporal worker drains in `onModuleDestroy`; the Temporal, Postgres and S3 connections close in `onApplicationShutdown`. In-flight activities therefore finish with their connections open (same rule as the API, see Shutdown order above).
- **Permanent failures:** `MediaActivities` turns `SourceMissingError` and `UnsupportedMediaError` into non-retryable `ApplicationFailure`s typed `SourceMissing` and `UnsupportedMedia`, so the job fails on the first attempt, and `OutputActivities` does the same for a missing ffmpeg (`MediaToolsMissing`). A file outside the accepted formats (`probe/accepted-formats.ts`), such as a playlist, is `UnsupportedMedia` too. Other errors are retried by the workflow's retry policy. (The SDK types a plain `Error` by its class name, so an error's `name` alone is not enough.)

```text
apps/worker/src/
├── main.ts                         # Nest application context, shutdown hooks
├── worker.module.ts                # config, logger, database, storage, probe, activities, worker service
├── temporal/temporal-worker.service.ts
├── aws/s3.module.ts                # S3 client from env, as WorkerRole when AWS_ROLE_ARN is set
├── temporal/temporal-client.module.ts  # Temporal client for the Schedule and the reconciler
├── storage/                        # MediaStorage: promote an upload, signed read URL, store outputs (S3MediaStorage)
├── probe/                          # MediaProbe: ffprobe on a signed URL (FfprobeMediaProbe, output mapper)
├── transcode/                      # MediaTranscoder: ffmpeg thumbnail, preview, HLS (FfmpegMediaTranscoder, progress parser)
├── steps/                          # StepRecorder and the guard shared by every step write
├── activities/                     # side effects: Nest @Injectable providers (DI, @repo/db)
│   ├── activities.ts               # activity interfaces (plain TS) the workflows type against
│   ├── job-status.activities.ts    # guarded job and step status writes
│   ├── media.activities.ts         # promoteSource, probeMedia (stores the metadata)
│   └── output.activities.ts        # createThumbnail, createPreview, createHlsRendition, writeHlsPlaylist
├── reconcile/                      # reconciler activities and the reconcile-jobs Schedule
└── workflows/                      # deterministic orchestration, bundled by Temporal
    ├── index.ts                    # workflowsPath entry: re-exports every workflow
    ├── process-job.workflow.ts     # the step graph and the review gate
    ├── plan.ts, review-gate.ts     # pure helpers: which outputs to make, when to refuse a review
    └── reconcile-jobs.workflow.ts
```

### Workflow determinism rule

Temporal replays workflow code from its event history, so workflow code must produce the same commands every time it runs:

- **No I/O and no side effects** in `workflows/`: no database, HTTP, file system or logging libraries. Do side effects in activities and call them through `proxyActivities<...>()`.
- **No Nest, `@repo/db` or Zod imports**, and no non-type imports from `activities/`. Import activity interfaces with `import type`. Temporal's bundler fails or bloats the bundle otherwise.
- **No `Date.now()`, `new Date()`, `Math.random()` or Node timers.** Use the deterministic APIs from `@temporalio/workflow` (`sleep`, `uuid4`, workflow time) when needed; take stored timestamps from the database in activities. The one exception is a label: `processJob` formats `new Date()`, which the SDK replaces with workflow time, for its current details.
- **Changing a workflow that has runs in progress** can break replay. Put new commands behind `patched('<change>')`, as `search-attributes` does, and keep a recorded history of an old run in `workflows/fixtures/` with a replay test. Remove the patch (`deprecatePatch`, then nothing) once no older run is open.

The worker bundles the compiled `dist(-dev)/workflows/index.js` at startup (`workflowsPath`). Workflow unit tests run on Temporal's time-skipping test server with mocked activities; activity tests that depend on SQL run on PGlite (in-memory Postgres).

> **Time skipping and waiting runs.** Awaiting a run's result on the time-skipping client lets the test server jump time forward whenever the run is idle. A run idle at the review gate has no timer, so the server jumps to the run's timeout and later Updates find no run. Tests that reach the gate therefore await the result on a plain client, which does not skip time.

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

The API and worker also build as container images, which a deployed stage runs (`openspec/changes/containerize-apps/`). Both Dockerfiles build from the repository root in two stages:

- **build:** install the whole workspace from the lockfile, `turbo build` the app and the packages it uses, then `pnpm deploy --prod` the one app. That copies `@repo/db` (with its SQL migrations) and `@repo/contracts` in as real folders, with production dependencies only. Each package's `files` field says what gets copied (`dist`, plus `drizzle` for `@repo/db`).
- **runtime:** `node` on Debian slim (Alpine can't run Temporal's native module), the deployed app, `tini` as PID 1 so `SIGTERM` reaches Node and stray `ffmpeg` processes are reaped, running as the non-root `node` user. The worker image adds FFmpeg from Debian's packages.

The API image also carries the one-off migration command, `node dist/migrate.js` (`src/migrate.ts`). The API process itself never migrates on startup: several API instances would race to apply them. Locally a compose `migrate` service runs it first; in staging a `migrate` container runs first in the API task (see [Staging stage](#staging-stage-deployed)). `docker-compose.yml` runs the images locally under the `apps` profile; see [Running Locally](./running-locally.md).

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
