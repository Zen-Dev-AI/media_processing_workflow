# System design

These docs teach system design from a real, working system. Each one takes a part of the media processing platform and explains what it does, how the data moves, which alternatives were considered and why this one was chosen. They also cover what breaks and what the design would need at a larger scale.

They are written the way a system design interview runs. Start from the problem and its requirements. Sketch the components. Then go deep on the hard parts: consistency, failure handling, backpressure and scaling. The difference from a whiteboard answer is that every claim here points at code you can read, run and break.

> **Where things live.** [`dev/`](../dev/README.md) is for working on the code: setup, commands, conventions and tests. `system-design/` is for understanding the system. The per-change decision records live in [`openspec/changes/archive/`](../openspec/changes/archive), and the required behavior lives in [`openspec/specs/`](../openspec/specs). These docs pull them together into one story and cite them as, for example, _ingestion D7_ (decision D7 of the `add-media-upload-ingestion` design).

## Reading order

| #   | Doc                                                              | What you learn                                                                                                      |
| --- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 0   | [The one-pager](00-one-pager.md)                                 | The 5-minute interview story: problem, role, architecture, decisions, what broke, results, what I'd change.         |
| 1   | [Business domain](01-business-domain.md)                         | The problem, the actors, the vocabulary, the job and step state machines, requirements and capacity estimates.      |
| 2   | [Architecture overview](02-architecture-overview.md)             | The components, what each one owns, sync and async boundaries, deployment topology and the technology choices.      |
| 3   | [Data model](03-data-model.md)                                   | Tables, keys and object-storage layout, and why Postgres (not Temporal, not S3) is the source of truth.             |
| 4   | [Upload and ingestion](04-upload-and-ingestion.md)               | Direct-to-storage uploads, event-driven job creation, at-least-once delivery, dead letters and redrive.             |
| 5   | [Workflow orchestration](05-workflow-orchestration.md)           | Durable execution with Temporal: the step graph, retries, heartbeats, task queues, the review gate, reconciliation. |
| 6   | [Consistency and idempotency](06-consistency-and-idempotency.md) | Guarded writes, the dual-write problem between Postgres and Temporal, races and how each one is closed.             |
| 7   | [Live updates](07-live-updates.md)                               | Server-sent events driven by Postgres `LISTEN/NOTIFY`: fan-out, batching, missed events and fallback.               |
| 8   | [Media delivery](08-media-delivery.md)                           | Signed URLs, HLS, and why the API rewrites playlists instead of proxying video bytes.                               |
| 9   | [Security](09-security.md)                                       | Tokens and refresh rotation, CSRF, rate limits, least-privilege IAM, and treating uploads as hostile input.         |
| 10  | [Failure modes](10-failure-modes.md)                             | Every known failure in one catalog: what retries, what the user sees and what recovers it.                          |
| 11  | [Scaling and evolution](11-scaling-and-evolution.md)             | Bottlenecks, how each part scales out, the planned AWS deployment, and the known limits.                            |
| 12  | [Interview questions](12-interview-questions.md)                 | Practice questions about this system, with answers that point back into these docs.                                 |

If you only have five minutes, read 0. If you only have half an hour, read 1, 2, 5 and 6. Those cover the core idea: a durable workflow engine drives the processing, and a relational database stays the single source of truth that the UI reads.

## The system in one picture

```mermaid
flowchart LR
  subgraph Browser
    web[Web app<br/>TanStack Start SPA]
  end
  subgraph Local["Local machine (later: ECS)"]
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
  web -- "12 signed GET (thumbnail, HLS segments)" --> media
```

| Arrows | What happens                                                                                                                                   |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1      | The browser asks the API for permission to upload and gets a signed form scoped to one object key.                                             |
| 2      | The browser sends the file straight to S3. The API never handles file bytes.                                                                   |
| 3      | S3 announces the finished upload on an SQS queue.                                                                                              |
| 4–5    | The API consumes the event, creates the job row once and starts one workflow run whose ID is the job ID.                                       |
| 6–7    | Temporal hands tasks to the worker, which copies the source to long-term storage, reads its metadata with ffprobe and runs ffmpeg in parallel. |
| 8      | Every status change is a guarded `UPDATE` in Postgres.                                                                                         |
| 9–10   | Database triggers announce each change, and the API pushes a small "job X changed" event to open browsers.                                     |
| 11–12  | The browser refetches the job through the normal API, then loads media straight from S3 through short-lived signed links.                      |

## Recurring design principles

These show up in nearly every doc. Watch for them:

- **One source of truth per fact.** Job status lives in Postgres. Workflow progress lives in Temporal. File bytes live in S3. Nothing keeps a second copy that could disagree: output existence comes from step status, not a separate table, and object keys come from the job ID, not stored paths.
- **Assume every message arrives at least once.** SQS redelivers, Temporal retries activities, and browsers reconnect. Every handler is idempotent and every write is guarded, so doing something twice costs only time.
- **Keep the slow path off the request path.** Uploads go straight to S3, transcodes run on a worker, and video bytes come from S3. The API stays a thin, fast coordinator.
- **Fail visibly, and recover where you can.** A permanent error fails a step on its first attempt, with a readable message. A transient one retries with backoff. What retries cannot fix is set aside (the dead-letter queue) or reconciled (a Temporal Schedule), never silently dropped.
- **External services sit behind interfaces.** Storage, events, probing and transcoding are each an interface bound to a DI token. Unit tests run offline with fakes, and a provider can change without touching the workflow.
- **Prove the risky part first.** Each change began with a spike against the real toolchain and recorded the results in its design. Several decisions in these docs exist because a spike showed the obvious approach did not work.
