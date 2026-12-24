# 2. Architecture overview

This doc sketches the system at the level of an interview whiteboard: the components, what each one owns, how they talk to each other, and why each big technology choice was made.

## Components and ownership

```mermaid
flowchart TB
  subgraph client[Browser]
    web["apps/web<br/>TanStack Start SPA<br/>React 19, TanStack Query, hls.js, React Flow"]
  end

  subgraph apps[Applications]
    api["apps/api (NestJS)<br/>HTTP API · auth · upload signing<br/>upload event consumer · SSE stream<br/>HLS playlist rewriting · review endpoint"]
    worker["apps/worker (NestJS app context)<br/>Temporal workers: main queue + transcode queue<br/>activities: status writes, promote, probe, ffmpeg<br/>reconcile Schedule"]
  end

  subgraph state[State]
    pg[("Postgres<br/>users, refresh_tokens<br/>jobs, job_steps<br/>triggers: NOTIFY job_changed")]
    tmp[["Temporal<br/>workflow histories, timers,<br/>task queues, schedules"]]
    s3i[("S3 ingest<br/>uploads/{jobId}")]
    s3m[("S3 media<br/>jobs/{id}/source<br/>jobs/{id}/outputs/...")]
    sqs[["SQS upload events<br/>+ DLQ"]]
  end

  subgraph shared[Shared packages]
    contracts["@repo/contracts<br/>Zod schemas, step graph,<br/>key helpers, workflow names"]
    db["@repo/db<br/>Drizzle schema, migrations,<br/>client, LISTEN helper"]
  end

  web -->|REST + SSE, bearer token| api
  web -->|signed POST / GET| s3i
  web -->|signed GET| s3m
  api --> pg
  api -->|start workflow, Update| tmp
  api -->|sign, HEAD| s3i
  api -->|sign GET, read playlists| s3m
  sqs -->|long poll| api
  s3i -->|ObjectCreated| sqs
  tmp -->|tasks| worker
  worker --> pg
  worker -->|copy, delete| s3i
  worker -->|put, signed GET| s3m
  web -.imports.-> contracts
  api -.imports.-> contracts
  api -.imports.-> db
  worker -.imports.-> contracts
  worker -.imports.-> db
```

| Component         | Owns                                                                                                 | Never does                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `apps/web`        | Rendering, the in-memory session, the upload form, the shared event stream, playback.                | Talks to Postgres or Temporal. Holds the refresh token where JS can read it. |
| `apps/api`        | Authentication, signing uploads, turning upload events into jobs, starting runs, reads, review, SSE. | Reads or writes media bytes. Runs ffmpeg. Decides job state on its own.      |
| `apps/worker`     | Everything a job does: status writes, promote, probe, transcode, playlists, reconciliation.          | Serves HTTP. Signs uploads.                                                  |
| Postgres          | The current state of users, sessions, jobs and steps. The single source of truth the UI reads.       | Orchestrates anything (no cron jobs, no queue tables).                       |
| Temporal          | What has happened in each run and what happens next: retries, timers, waiting for a review.          | Serves the UI. The API never reads workflow history to show a job.           |
| S3                | File bytes: uploads (temporary) and sources and outputs (long-term).                                 | Holds metadata the app depends on (beyond the original filename).            |
| SQS               | Delivering "an upload finished" at least once, and keeping failures (the DLQ).                       | Holds job state.                                                             |
| `@repo/contracts` | The shared vocabulary: request and response schemas, the step graph, key layout, workflow names.     | Imports a framework or a database. It has only Zod.                          |
| `@repo/db`        | The schema, migrations, the client factory and the notification listener.                            | Contains business logic.                                                     |

The dependency rules are enforced by convention and review: `apps/web` imports only `@repo/contracts`, and `@repo/contracts` imports only Zod. Several contract modules (`steps.ts`, `processing.ts`) do not even import Zod, because workflow code imports them inside Temporal's sandbox (see [Workflow orchestration](05-workflow-orchestration.md#determinism-the-one-hard-rule)).

## Synchronous and asynchronous boundaries

A good architecture makes it obvious which calls wait and which hand work off. Here, user-facing requests are short and synchronous. Everything slow goes through a queue or a workflow.

| Interaction                    | Style                         | Why                                                                                |
| ------------------------------ | ----------------------------- | ---------------------------------------------------------------------------------- |
| Browser → API (REST)           | Sync request/response         | Short reads and small writes only.                                                 |
| Browser → S3 upload            | Sync, but straight to storage | Large bytes skip the API entirely.                                                 |
| S3 → SQS → API                 | Async, at-least-once          | Decouples "the upload finished" from "the API is up and Temporal is reachable".    |
| API → Temporal (start)         | Sync call, async work         | The start is quick (5 s deadline). The run itself takes minutes and is durable.    |
| Temporal → worker              | Async, pull-based task queues | Workers pull when they have capacity. That is the backpressure mechanism.          |
| Worker → Postgres              | Sync, guarded writes          | Each write is small, idempotent and retried by Temporal until it succeeds.         |
| Postgres → API (NOTIFY)        | Async, best-effort            | Announces changes cheaply. Gaps are covered by a resync.                           |
| API → browser (SSE)            | Async push                    | One-way invalidations. The browser then reads through the normal sync endpoints.   |
| API → Temporal (review Update) | Sync, request/response        | The user needs to know whether the decision was accepted, so a Signal will not do. |

A pattern to notice: every async hop carries **identifiers, not data**. The S3 event carries a key, the workflow input is `{ jobId }`, and the SSE event is `{ jobId, parts }`. The receiver then reads the current state from the source of truth. This keeps messages small, avoids stale payloads, and means a duplicate or reordered message can never overwrite newer data.

## A job's life, end to end

```mermaid
sequenceDiagram
  autonumber
  actor U as Uploader
  participant W as Web
  participant A as API
  participant S3 as S3 ingest
  participant Q as SQS
  participant P as Postgres
  participant T as Temporal
  participant K as Worker
  participant M as S3 media

  U->>W: choose file
  W->>A: POST /uploads {filename, type, size}
  A-->>W: {jobId, upload: {url, fields}} (signed, 15 min)
  W->>S3: POST form (fields, then file)
  S3-->>W: 204
  S3->>Q: ObjectCreated uploads/{jobId}
  A->>Q: ReceiveMessage (long poll)
  Q-->>A: event
  A->>S3: HEAD uploads/{jobId}
  A->>P: INSERT job (queued) ON CONFLICT DO NOTHING
  A->>T: start processJob (workflowId = jobId)
  A->>Q: DeleteMessage
  T->>K: workflow task
  K->>P: markRunning (+ 10 pending steps)
  K->>M: promote (copy, then delete the upload)
  K->>M: probe (ffprobe on a signed URL)
  par outputs side by side
    K->>M: thumbnail
  and
    K->>M: preview (transcode queue), then captions (Amazon Transcribe)
  and
    K->>M: HLS renditions (transcode queue), then playlist
  end
  K->>P: markAwaitingReview
  P-->>A: NOTIFY job:{id}
  A-->>W: SSE job-changed
  W->>A: GET /jobs/{id}
  U->>W: Approve
  W->>A: POST /jobs/{id}/review
  A->>T: executeUpdate submitReview
  T->>K: run Update handler
  K->>P: markReviewed (succeeded)
  T-->>A: result
  A-->>W: 200 {job: succeeded}
```

## Deployment topology

**Today (development and e2e).** The apps, Postgres and Temporal run on the developer's machine (`docker compose up` and `pnpm dev`). S3 and SQS come from a real AWS stage built with CDK. Each app assumes its own IAM role, chained from the developer's SSO sign-in, so every local run exercises the same least-privilege access a deployed app would get.

```text
  developer machine                                    AWS account
  +-----------------------------------+                +-------------------------------+
  | docker: Postgres 16, Temporal dev |                | MediaIngestion-dev            |
  | pnpm dev: web :3000, api :3001,   |  AssumeRole    |   ingest bucket, media bucket |
  |           worker (no port)        | -------------> |   upload queue + DLQ          |
  |                                   |                |   ApiRole, WorkerRole         |
  | pnpm test:e2e: web :3100,         | -------------> | MediaIngestion-e2e (same)     |
  |   api :3101, worker (e2e queue)   |                |                               |
  +-----------------------------------+                +-------------------------------+
```

**Staging (deployed for walkthroughs, then destroyed).** The same code with different configuration ([Scaling and evolution](11-scaling-and-evolution.md#the-deployed-stage)):

- the web app as static files on S3 behind CloudFront, which also sends `/api/*` to a load balancer in front of the API;
- the API and worker as separate ECS Fargate services, each with its own task role (the same IAM statements, trusted by ECS instead of the developer's sign-in);
- RDS PostgreSQL instead of the Docker container, migrated before each new API task serves;
- Temporal Cloud instead of the dev server.

## Technology choices and their tradeoffs

Each choice below lists what was picked, the main alternatives, and why. The full reasoning is in the cited OpenSpec design.

### Orchestration: Temporal (durable execution)

**Picked:** Temporal, with workflows in TypeScript (_walking-skeleton D1, D2_).

**Alternatives:**

- A queue plus hand-written state machine (SQS or BullMQ, with a `jobs.state` column and workers that pick up the next step). It is simple at first. But retries, timeouts, fan-out and join, "wait days for a human", and recovery after a crash all become your code, and each one is a place for bugs.
- AWS Step Functions. Managed and durable, but the graph is JSON or YAML outside the codebase, local development needs an emulator, and it ties the core of the app to one cloud.
- A cron job that scans the database. It polls, it is slow to react, and it is hard to make exactly-once.

**Why:** the pipeline is long-running, parallel, partially failing and waits on humans. That is exactly what durable execution is for. The workflow is ordinary async TypeScript (`await promote(); await probe(); await Promise.allSettled([...])`), and Temporal makes it survive crashes, retry each step with its own policy, and sleep for free at the review gate.

**Cost:** a new operational dependency, a strict determinism rule for workflow code, and versioning work whenever a workflow changes while runs are in flight. Temporal is deliberately _not_ hidden behind an interface: workflows are written against its programming model, so an abstraction would leak or reduce it to a lowest common denominator (_walking-skeleton D2_).

### Source of truth: Postgres, written by activities

**Picked:** Postgres holds job and step status. Workflows write it through activities with guarded `UPDATE`s, and the UI reads only Postgres (_walking-skeleton D3_).

**Alternative:** read status from Temporal (`describe`, visibility queries). That would need no jobs table, but it couples the UI to Temporal's query model, makes filtering and sorting depend on search attributes, and leaves nowhere for relational data (users, reviews, metadata). See [Data model](03-data-model.md#why-postgres-is-the-source-of-truth).

### Ingestion: S3 events through SQS, consumed by the API

**Picked:** the browser uploads with a signed POST. S3 publishes `ObjectCreated` to SQS, and an API module long-polls SQS (_ingestion D5–D7_).

**Alternatives:** upload through the API (puts every byte through Node), or have the client call "create job" after uploading (a client crash between the two leaves an orphan upload, and the client must be trusted). See [Upload and ingestion](04-upload-and-ingestion.md).

### Live updates: SSE fed by Postgres LISTEN/NOTIFY

**Picked:** database triggers `NOTIFY` on every job and step write. Each API instance `LISTEN`s once and pushes small invalidation events over server-sent events (_live-updates D1, D2_).

**Alternatives:** WebSockets (two-way, which is not needed, plus an upgrade path), Redis pub/sub (new infrastructure), or explicit publishes from every write site (easy to forget). See [Live updates](07-live-updates.md).

### Real AWS for dev instead of an emulator

**Picked:** a real, disposable AWS stage per environment, defined once in CDK (_aws-environment D1_). LocalStack was used first and then removed.

**Why:** a single definition of the infrastructure, with real IAM, CORS and S3 events on every run. An emulator never enforced IAM, so permission bugs would surface only after deployment.

**Cost:** development needs network access and an AWS sign-in, and a stage costs a little money while it is up.

### API and worker as separate apps

**Picked:** two NestJS apps that share contracts and the database package (_walking-skeleton D6_).

**Why:** they scale on different signals (requests versus CPU-bound transcodes), they fail independently, and an HTTP request should never compete with ffmpeg for the event loop. The worker is a Nest _application context_ (DI, config, logging) with no HTTP server.

**Alternative considered:** a third app for the upload consumer (`apps/ingestor`). It is cleaner, but it is one more process to run. Because the consumer sits behind `UploadEventSource`, splitting it out later is a cheap refactor (_ingestion D6_).

### Monorepo with contract-first validation

**Picked:** one Turborepo with `@repo/contracts` (Zod 4) as the shared language. The API validates requests and serializes responses with the same schemas the web app parses with, and e2e tests parse responses with them to catch drift.

**Why:** a type or shape change shows up as a compile error in every consumer in one PR. The cost is a build graph (`^build` dependencies) and the discipline of keeping contracts framework-free.

### Web: a static SPA

**Picked:** TanStack Start in SPA mode, with no server rendering. The app is static files that call the API directly.

**Why:** the app sits behind sign-in, so server rendering buys nothing for SEO. A static deploy is cheaper and simpler. The cost is that the API must handle CORS and CSRF for a cross-origin client ([Security](09-security.md)).

## Where to look in the code

Each main folder has a README that walks through its files, its data flow and its key code:

| Concern                    | Read                                                                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vocabulary and step graph  | `packages/contracts/src/steps.ts`, `jobs.ts`, `uploads.ts`, `processing.ts`                                                                                          |
| Schema and triggers        | [`packages/db`](../packages/db/README.md)                                                                                                                            |
| Upload to job              | [`uploads`](../apps/api/src/uploads/README.md), [`ingestion`](../apps/api/src/ingestion/README.md), [`set-aside-events`](../apps/api/src/set-aside-events/README.md) |
| The workflow               | [`workflows`](../apps/worker/src/workflows/README.md), [`reconcile`](../apps/worker/src/reconcile/README.md)                                                         |
| Work and status writes     | [`activities`](../apps/worker/src/activities/README.md), [`steps`](../apps/worker/src/steps/README.md)                                                               |
| Media                      | [`transcode`](../apps/worker/src/transcode/README.md), [`transcribe`](../apps/worker/src/transcribe/README.md)                                                       |
| Reading and reviewing jobs | [API `jobs`](../apps/api/src/jobs/README.md), [the job page](../apps/web/src/pages/_signed-in/jobs/$jobId/README.md)                                                 |
| Live updates               | [API `job-events`](../apps/api/src/job-events/README.md), [the jobs page](../apps/web/src/pages/_signed-in/jobs/README.md)                                           |
| Sign-in                    | [API `auth`](../apps/api/src/auth/README.md), [web `auth`](../apps/web/src/auth/README.md)                                                                           |
| Infrastructure and IAM     | [`infra`](../infra/README.md)                                                                                                                                        |

## Check yourself

Answer out loud first, then open the answer.

<details>
<summary><strong>Temporal is down. What still works?</strong></summary>

Reading jobs, signing uploads and uploading, because none of them needs Temporal. Upload events wait in SQS for a few minutes before their jobs are marked `failed`. Reviews answer `503`.

</details>

<details>
<summary><strong>Messages here carry IDs, not data. What does that buy?</strong></summary>

A late or repeated message cannot overwrite newer data, since the receiver always reads the current state. It also keeps messages small, and keeps access rules in one place.

</details>

<details>
<summary><strong>Why is Temporal not hidden behind an interface, when S3 and ffmpeg are?</strong></summary>

Workflows are written in its programming model: replay, activities, updates. An interface would either leak all of that or offer so little that Temporal was not worth having. Storage and transcoding are small, replaceable calls.

</details>
