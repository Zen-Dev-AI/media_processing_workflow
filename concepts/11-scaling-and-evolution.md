# 11. Scaling and evolution

The system has one user. It runs on a laptop, or on a staging stage in AWS that is deployed for walkthroughs and then destroyed. This doc asks the interview question "now make it handle 100× the load": where it breaks first, how each component scales out, what the AWS deployment looks like, and which shortcuts would need paying back.

## Which components hold state

Scaling starts with knowing which parts can simply be copied:

| Component | Stateless?                                                        | Scales by                                                       |
| --------- | ----------------------------------------------------------------- | --------------------------------------------------------------- |
| Web app   | Yes (static files)                                                | A CDN                                                           |
| API       | Almost: rate-limit counters and open SSE streams are per instance | More instances behind a load balancer                           |
| Worker    | Yes: all progress is in Temporal and Postgres                     | More instances; per-queue deployments                           |
| Postgres  | No                                                                | Vertical size, read replicas, then partitioning                 |
| Temporal  | No (managed or clustered)                                         | Temporal Cloud, or more history shards in a self-hosted cluster |
| S3, SQS   | Managed                                                           | Effectively unlimited for this workload                         |

Because the API and the worker keep no state of their own, both scale horizontally. The interesting limits are in shared state (Postgres, Temporal) and in raw CPU.

## Bottlenecks, in the order they appear

Using the estimate from [Business domain](01-business-domain.md#back-of-envelope-estimates) (1,000 uploads a day, ~15–20 CPU-minutes each) and growing it:

### 1. Transcode CPU (first, and by far the biggest)

Each job needs minutes of CPU. At `TRANSCODE_CONCURRENCY=2`, one worker finishes a few jobs an hour. That is the first wall, and the architecture already has the levers:

- **More workers.** Workers pull from the transcode queue, so adding instances drains it faster with no coordination. Autoscale on **queue backlog** (Temporal exposes schedule-to-start latency and task queue backlog), not on CPU: a busy worker at 100% CPU is the goal, while a growing backlog is the signal.
- **Right-size the box.** `TRANSCODE_CONCURRENCY` should roughly equal the vCPUs divided by the threads each ffmpeg uses. Compute-optimized instances, or Spot capacity, because a lost transcode is just retried.
- **Split by rendition.** Already done: the three renditions and the preview are separate activities, so one job spreads across several workers in parallel.
- **Segment-level parallelism.** For long videos, split the source into chunks, transcode chunks on many workers, then concatenate. That is a bigger change (a child workflow per chunk, plus an assembly step), and it pays off only for long sources.
- **Managed analysis** is already in: captions run in Amazon Transcribe behind the `SpeechTranscriber` interface, and the wait for its event is reusable for other services (_add-captions D2_).
- **Managed transcoding** (AWS Elemental MediaConvert). Rejected for learning reasons and per-minute cost, but the `MediaTranscoder` interface is the seam where it would land (_pipeline D5_).
- **GPU encoding** (NVENC) trades quality per bit for much higher throughput.

### 2. Postgres write volume from progress updates

Progress writes dominate: about 600 per job. At 100× the volume (100,000 jobs a day), that is about 60 million small updates a day, or roughly 700 per second on average and several thousand at peak. Each one also fires a trigger and a `NOTIFY`. Levers, cheapest first:

- **Write progress less often** (every 5 s instead of 2 s): a 60% cut, invisible to users.
- **Do not persist progress at all.** Keep it in the heartbeat (Temporal already has it) or in Redis, and write only status transitions to Postgres. The UI would then read progress through a different path.
- **Skip `NOTIFY` for progress-only updates** with a `WHEN` clause on the trigger. This was rejected earlier because job pages show live progress (_efficiency D1_), but at scale progress could move to a separate channel.
- **Tune for update-heavy rows:** a lower `fillfactor` on `job_steps` allows HOT updates, which avoids index churn.

### 3. `NOTIFY` and the listener

All notifications go through one global queue in Postgres, and every API instance receives every notification. Up to a few thousand notifications a second this is fine. Beyond that:

- Notifications are serialized at commit, which adds contention to every writing transaction.
- With many API instances, each one processes every event even if none of its streams care.

The next design is a real pub/sub layer: the trigger (or an outbox relay) publishes to Redis Streams, SNS with SQS, or Kafka, partitioned by job, and API instances subscribe only to what their connected users watch. The invalidation-only event format would not need to change.

### 4. SSE connections

Each open stream costs a socket and two timers. Node handles tens of thousands of idle sockets per instance. The cap (`JOB_EVENTS_MAX_STREAMS`, 100) is a safety limit for load tests, not a hard ceiling. To scale: raise the cap per instance after measuring, add instances, and check the load balancer's connection limits and idle timeout. For very large fan-out, managed push (API Gateway WebSockets or AWS AppSync) takes connections off the API entirely.

### 5. The ingestion consumer

Messages are handled one at a time in each API instance. The levers: handle each received batch of 10 concurrently (the handler is idempotent, so this is safe), run more consumers (every API instance already consumes), or split the consumer into its own service (`UploadEventSource` makes that a small refactor). Note that a job start takes milliseconds, so one consumer manages hundreds of uploads a minute before this matters.

### 6. Reads

`GET /jobs` returns one page at a time, newest first: keyset pagination on `(created_at, id)` with a composite index, so a page costs the same however many jobs exist (_harden-for-growth D2_). The cursor is the last job of the previous page, and its timestamp is compared in SQL, so microsecond precision never passes through JavaScript. Offset paging was rejected: new jobs shift every page, and deep offsets scan the skipped rows. Next would come per-tenant filtering once there are tenants, and patching a changed job into the cached list instead of refetching the loaded pages. `GET /jobs/:id` is a primary-key lookup plus ten step rows, which stays cheap. Read replicas can serve the lists if the primary gets busy, with the caveat that a replica lags, so a page could refetch after an event and still see old data. Routing event-driven refetches to the primary avoids that.

### 7. Temporal

About 100 history events per job is light. At very large scale the concerns are history size per run (fine here: the workflow fans out to 5 activities, not thousands) and the rate of workflow starts. Temporal Cloud scales by namespace capacity. Two habits matter more than raw size: keep activity inputs and outputs small (this system passes IDs and a 1 KB metadata object, never file contents), and never let a workflow's history grow without bound. A workflow that loops forever must use continue-as-new.

## The deployed stage

`staging` runs the whole system in AWS. It is kept simple on purpose, because it holds test data and is destroyed after use:

```mermaid
flowchart TB
  user[Browser] --> cf[CloudFront]
  cf -->|"/*"| webs3[(S3: web build)]
  cf -->|"/api/*"| alb["Load balancer<br/>CloudFront only"]
  alb --> api[ECS Fargate: API<br/>one task, migrates first]
  api --> rds[(RDS PostgreSQL)]
  api --> tc[[Temporal Cloud]]
  ingest[(S3 ingest)] --> sqs[[SQS + DLQ]] --> api
  tc --> worker[ECS Fargate: worker<br/>one task, both queues]
  worker --> rds
  worker --> media[(S3 media)]
  user -->|signed links| media
```

What changes between a laptop and staging, and what more load would add:

| Concern          | Local                                      | Staging (built)                                                    | For real traffic (not built)                                                                    |
| ---------------- | ------------------------------------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Credentials      | `AWS_ROLE_ARN` assumed from an SSO profile | ECS task roles with the same statements                            | Same                                                                                            |
| Postgres         | Docker                                     | RDS PostgreSQL, one small instance                                 | A standby and backups; a pooler for queries, with `LISTEN` on a direct connection               |
| Temporal         | Dev server in Docker                       | Temporal Cloud with an API key                                     | A namespace per stage                                                                           |
| Workers          | One process, both queues                   | One task, both queues, one transcode at a time                     | A service per queue, the transcode one autoscaled on backlog                                    |
| Media delivery   | Signed links; the API rewrites playlists   | Same                                                               | CloudFront with signed cookies ([proposed](08-media-delivery.md#with-a-cdn-proposed-not-built)) |
| Web              | Vite dev server                            | Static build on S3 behind CloudFront                               | Same                                                                                            |
| Migrations       | `pnpm db:migrate` by hand                  | A `migrate` container that must succeed before the API task serves | A separate step before the rollout, once several API tasks start together                       |
| Workflow changes | `patched()` and replay tests               | Same                                                               | Worker versioning, so old runs finish on old code                                               |
| Observability    | Logs and the Temporal UI                   | Logs in CloudWatch, kept a week                                    | Metrics and alarms, on the DLQ and on backlog first                                             |

The code was shaped for this from the start. Every external service is behind an interface, credentials come from the default chain when no role ARN is set, the transcode queue is already separate, and stage settings come from stack outputs rather than code. The constructs are in [`infra/`](../infra/README.md).

## Multi-tenancy

The step from one user to many organizations touches almost every layer, which makes it a good design exercise:

1. **Data:** `owner_id` or `team_id` on `jobs` (and on any future table), with an index leading on it. Consider Postgres row-level security as a second line of defense.
2. **API:** every query filtered by the caller's tenant. `GET /jobs/:id` must return 404, not 403, for another tenant's job. Review and playlist routes check ownership.
3. **Events:** `JobEventStreams` needs the tenant per job to filter fan-out, and the `NOTIFY` payload or a lookup must provide it.
4. **Storage:** a tenant prefix in keys (`tenants/<t>/jobs/<id>/...`) allows per-tenant IAM, lifecycle and cost reports.
5. **Fairness:** one tenant uploading 1,000 files must not starve the others. Options include a task queue per priority tier, per-tenant concurrency limits, or Temporal's task queue fairness features.
6. **Roles:** separate uploader and reviewer permissions. The review gate already records who decided.

## Load testing (planned)

k6 tests are next on the roadmap. Some of the knobs they will turn are already in place:

| Knob                     | Where             | Question it answers                               |
| ------------------------ | ----------------- | ------------------------------------------------- |
| `TRANSCODE_CONCURRENCY`  | Worker env        | Throughput against CPU saturation per worker      |
| `JOB_EVENTS_MAX_STREAMS` | API env           | Connections per instance before latency degrades  |
| `JOB_EVENTS_BATCH_MS`    | Constant (250 ms) | Event write volume against update latency         |
| `THROTTLE_LIMIT`         | API env           | Whether limits protect without hurting normal use |
| Progress write interval  | Constant (2 s)    | Database write load against UI smoothness         |

Useful metrics to watch: p95 time from upload to `awaiting_review`, transcode queue backlog, Postgres commits per second and `NOTIFY` queue usage (`pg_notification_queue_usage()`), SSE streams per instance, and event-to-refetch latency in the browser.

## Known limits and technical debt

Collected from the design records, with the trigger that would make each one worth fixing:

| Item                                     | Fix when…                                                       |
| ---------------------------------------- | --------------------------------------------------------------- |
| `patched()` branches kept by hand        | They pile up; worker versioning then replaces them              |
| In-memory rate limits                    | More than one API instance                                      |
| No authorization or tenants              | A second user                                                   |
| Start-timeout window without an outbox   | Starts time out in practice, so jobs fail that could have run   |
| Presigned URLs instead of a CDN          | Viewers outnumber uploaders, or viewing sessions exceed an hour |
| One process polls both task queues       | Status writes lag behind transcodes under load                  |
| Progress persisted in Postgres every 2 s | Progress writes show up as the top source of database load      |
| `NOTIFY`-based fan-out                   | Many API instances, or thousands of notifications a second      |
| ffmpeg not sandboxed                     | Untrusted users can upload                                      |
| DLQ without an alarm                     | A deployed stage that real users depend on                      |

## How this design evolved

The OpenSpec archive records each step. It is worth reading in order, because each change fixed a problem the previous one exposed:

1. **Jobs walking skeleton.** A dummy workflow end to end: API → Temporal → worker → Postgres → polling UI. It proved the toolchain (TypeScript 7, ESM, Temporal) before anything depended on it.
2. **Media upload ingestion.** Real uploads through signed POSTs, S3 events through SQS (on LocalStack at first), then promote and probe.
3. **AWS dev environment.** LocalStack replaced with real, disposable CDK stages and least-privilege roles.
4. **Authentication.** Every route signed-in by default, plus rotating refresh tokens.
5. **Processing pipeline.** The step graph, ffmpeg outputs, the transcode queue, HLS delivery, the review gate, the reconciler and set-aside events.
6. **Live job updates.** SSE and `LISTEN/NOTIFY` replaced polling.
7. **Improve live update efficiency.** Batching per instance and per-part invalidation, after the progress flood showed up.
8. **Dev user.** Developer experience: a seeded account and a pre-filled sign-in form in development only.
9. **Stop run for ended job.** A run whose job already ended (for example, failed by the API after its start attempts ran out) stops at once instead of processing.
10. **Harden for growth.** Fixes from a full code review for what breaks as jobs pile up: the reconciler rotates through jobs that wait instead of rechecking the same 100, `GET /jobs` pages, and transcodes download the source instead of outliving a signed URL.
11. **Containerize the apps, then a staging stage.** The same code in AWS: ECS, RDS, Temporal Cloud and CloudFront, deployed and destroyed with one command each.
12. **Search attributes and captions.** Finding a run by what happened to its job, and a first managed service behind an event.
13. **Harden media inputs, and ride out outages.** Playlists refused before FFmpeg opens them, heartbeats only while a step advances, and step results that survive a database outage.

Ship a thin working slice, then measure and fix what actually hurts. That is the most transferable lesson in this repository.

## Check yourself

Answer out loud first, then open the answer.

<details>
<summary><strong>You add a second API instance. What works, and what breaks?</strong></summary>

Reads, uploads, ingestion and live updates all work: each instance has its own listener, and creating a job is idempotent. Rate limits get weaker, because each instance counts for itself.

</details>

<details>
<summary><strong>Why scale workers on queue backlog and not on CPU?</strong></summary>

A transcoding worker should be at 100% CPU, so high CPU says nothing about demand. A growing backlog says work arrives faster than it is done.

</details>

<details>
<summary><strong>What would you change first for real users?</strong></summary>

Add ownership to jobs, sandbox ffmpeg, and put an alarm on the dead-letter queue. Speed comes later: one worker is slow, but it loses nothing.

</details>
