# Concepts: start here

This is the "how and why" of the project: a media processing platform where you upload a video, a durable workflow processes it, and a person approves the result. You can read every page without opening the code. When you want the code, each page links to a README next to it.

| Folder                                                                     | What it's for                                      |
| -------------------------------------------------------------------------- | -------------------------------------------------- |
| `concepts/` (here)                                                         | The ideas, the tradeoffs and what breaks           |
| [`docs/`](../docs/README.md)                                               | Running, testing and extending the project         |
| [Feature READMEs](../docs/architecture.md#where-each-feature-is-explained) | How one folder's code works, with something to try |
| [`openspec/`](../openspec)                                                 | Required behavior, and the record of each decision |

A citation like _ingestion D7_ means decision D7 in the design of that change, under [`openspec/changes/archive/`](../openspec/changes/archive).

## What to read, in order

Read the page, answer its questions, then open the code. Do the README's "Try it" before moving on: predict what breaks, then run it.

| Step | Read                                                                                                | Then open                                                                                                                                                                   |
| ---- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | [Business domain](01-business-domain.md), then [Architecture overview](02-architecture-overview.md) | [Run the app](../docs/running-locally.md) and upload `test-fixtures/media/clip.mp4`                                                                                         |
| 2    | [One upload, traced](13-one-upload-traced.md)                                                       | The files it names, in that order                                                                                                                                           |
| 3    | [Data model](03-data-model.md)                                                                      | [`packages/db`](../packages/db/README.md)                                                                                                                                   |
| 4    | [Upload and ingestion](04-upload-and-ingestion.md)                                                  | [`uploads`](../apps/api/src/uploads/README.md), [`ingestion`](../apps/api/src/ingestion/README.md), [`set-aside-events`](../apps/api/src/set-aside-events/README.md)        |
| 5    | [Workflow orchestration](05-workflow-orchestration.md)                                              | [`workflows`](../apps/worker/src/workflows/README.md), [`activities`](../apps/worker/src/activities/README.md), [`transcribe`](../apps/worker/src/transcribe/README.md)     |
| 6    | [Consistency and idempotency](06-consistency-and-idempotency.md)                                    | [`steps`](../apps/worker/src/steps/README.md), [`reconcile`](../apps/worker/src/reconcile/README.md)                                                                        |
| 7    | [Live updates](07-live-updates.md)                                                                  | [API `job-events`](../apps/api/src/job-events/README.md), [the jobs page](../apps/web/src/pages/_signed-in/jobs/README.md)                                                  |
| 8    | [Media delivery](08-media-delivery.md)                                                              | [`transcode`](../apps/worker/src/transcode/README.md), [API `jobs`](../apps/api/src/jobs/README.md), [the job page](../apps/web/src/pages/_signed-in/jobs/$jobId/README.md) |
| 9    | [Security](09-security.md)                                                                          | [API `auth`](../apps/api/src/auth/README.md), [web `auth`](../apps/web/src/auth/README.md), [`infra`](../infra/README.md)                                                   |
| 10   | [Failure modes](10-failure-modes.md), then [Scaling and evolution](11-scaling-and-evolution.md)     | [UX walkthrough](../docs/ux-walkthrough.md): break something on purpose                                                                                                     |
| 11   | [Interview questions](12-interview-questions.md), then [The one-pager](00-one-pager.md), out loud   | Nothing. This is the test                                                                                                                                                   |

Short on time? In half an hour, read 01, 02 and 13. In an hour, add 05 and 06: a durable workflow engine drives the processing, and a relational database stays the one source of truth.

## The system in one picture

```mermaid
flowchart LR
  subgraph Browser
    web[Web app<br/>TanStack Start SPA]
  end
  subgraph Local["Your machine, or ECS on staging"]
    api[API<br/>NestJS]
    worker[Worker<br/>NestJS + Temporal worker]
    pg[(Postgres<br/>source of truth)]
    temporal[[Temporal<br/>durable workflows]]
  end
  subgraph AWS["AWS stage (CDK)"]
    ingest[(S3 ingest bucket<br/>1-day expiry)]
    queue[[SQS upload events<br/>+ dead-letter queue]]
    media[(S3 media bucket)]
  end

  web -- "1 POST /uploads" --> api
  web -- "2 signed POST (file bytes)" --> ingest
  ingest -- "3 ObjectCreated" --> queue
  queue -- "4 long poll" --> api
  api -- "5 insert job, start workflow" --> pg
  api -- "5" --> temporal
  temporal -- "6 tasks" --> worker
  worker -- "7 promote, probe, transcode" --> media
  worker -- "8 guarded status writes" --> pg
  pg -- "9 NOTIFY" --> api
  api -- "10 SSE: job changed" --> web
  web -- "11 GET /jobs/:id" --> api
  web -- "12 signed GET (outputs, HLS segments)" --> media
```

| Arrows | What happens                                                                                                                                                                         |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1      | The browser asks the API for permission to upload and gets a signed form scoped to one object key.                                                                                   |
| 2      | The browser sends the file straight to S3. The API never handles file bytes.                                                                                                         |
| 3      | S3 announces the finished upload on an SQS queue.                                                                                                                                    |
| 4–5    | The API consumes the event, creates the job row once and starts one workflow run whose ID is the job ID.                                                                             |
| 6–7    | Temporal hands tasks to the worker, which copies the source to long-term storage, reads its metadata with ffprobe, runs ffmpeg in parallel and has Amazon Transcribe write captions. |
| 8      | Every status change is a guarded `UPDATE` in Postgres.                                                                                                                               |
| 9–10   | Database triggers announce each change, and the API pushes a small "job X changed" event to open browsers.                                                                           |
| 11–12  | The browser refetches the job through the normal API, then loads media straight from S3 through short-lived signed links.                                                            |

## Recurring design principles

These show up in nearly every doc. Watch for them:

- **One source of truth per fact.** Job status lives in Postgres. Workflow progress lives in Temporal. File bytes live in S3. Nothing keeps a second copy that could disagree: output existence comes from step status, not a separate table, and object keys come from the job ID, not stored paths.
- **Assume every message arrives at least once.** SQS redelivers, Temporal retries activities, and browsers reconnect. Every handler is idempotent and every write is guarded, so doing something twice costs only time.
- **Keep the slow path off the request path.** Uploads go straight to S3, transcodes run on a worker, and video bytes come from S3. The API stays a thin, fast coordinator.
- **Fail visibly, and recover where you can.** A permanent error fails a step on its first attempt, with a readable message. A transient one retries with backoff. What retries cannot fix is set aside (the dead-letter queue) or reconciled (a Temporal Schedule), never silently dropped.
- **External services sit behind interfaces.** Storage, events, probing, transcoding and transcription are each an interface bound to a DI token. Unit tests run offline with fakes, and a provider can change without touching the workflow.
- **Prove the risky part first.** Each change began with a spike against the real toolchain and recorded the results in its design. Several decisions in these docs exist because a spike showed the obvious approach did not work.

## Rebuild it

Reading shows you a solution. Rebuilding shows you why it has that shape. For each exercise, make a branch, empty the function bodies named below but keep their names and types, and write them again until the tests pass. Don't look at the old code first. Compare at the end with `git diff main`.

1. **The output plan** (about 30 minutes). Empty `planOutputs` in `apps/worker/src/workflows/plan.ts`. Read [01's business rules](01-business-domain.md#the-step-graph-and-step-state-machine) first.

   ```bash
   pnpm --filter @repo/worker exec vitest run src/workflows/plan
   ```

2. **Batching live updates** (an hour or two). Empty `batchJobEvents` in `apps/api/src/job-events/job-event-streams.ts`. The hard question is when the window closes. Read [07 on batching](07-live-updates.md#batching-once-per-instance-before-fan-out) first.

   ```bash
   pnpm --filter @repo/api exec vitest run job-event-streams
   ```

3. **The reconciler** (half a day). Empty the methods in `apps/worker/src/reconcile/reconcile.activities.ts`. You need guarded writes, a fair queue and a clear idea of what each run status means. Read [05 on reconciliation](05-workflow-orchestration.md#reconciliation-the-safety-net) first.

   ```bash
   pnpm --filter @repo/worker exec vitest run reconcile.activities
   ```
