# 0. The one-pager

The 5-minute version of this project, for a project deep dive in an interview. Say it out loud in this order; every line links to the doc that backs it up when the follow-ups come.

## 1. Problem and who it's for (30 s)

A media team uploads audio and video and needs web-ready outputs: a thumbnail, a browser preview and adaptive HLS streams. A person checks each result before it's published (QC). Uploads are large (up to 500 MB), transcodes take minutes to an hour, and workers die mid-job. So the hard part isn't ffmpeg, it's **long-running work that survives failures and stays visible to the user**. ([Business domain](01-business-domain.md))

## 2. My role (10 s)

Solo, end to end: product scope, architecture, the API, worker, web app, AWS infrastructure (CDK) and tests. Built in small changes, each designed first as an OpenSpec proposal with its decisions written down.

## 3. Architecture (60 s)

```mermaid
flowchart LR
  web[Web SPA] -- signed POST --> s3in[(S3 ingest)]
  s3in -- event --> sqs[[SQS + DLQ]] --> api[API]
  api -- start run --> tmp[[Temporal]] --> worker[Worker: ffprobe, ffmpeg]
  worker --> s3out[(S3 media)]
  worker -- guarded writes --> pg[(Postgres)]
  pg -- NOTIFY --> api -- SSE --> web
```

- The browser uploads **straight to S3** with a narrow signed form; the API never touches file bytes.
- S3 → SQS → API creates the job **once** and starts **one** workflow run, whose ID is the job ID.
- A **Temporal** workflow runs 10 steps: promote, probe, thumbnail, preview, 3 HLS renditions, playlist, captions, then waits for a QC decision for as long as it takes.
- **Postgres is the source of truth** the UI reads. Database triggers announce every change, and the API pushes "job X changed" over SSE.

## 4. Key decisions and trade-offs (90 s)

1. **Temporal for orchestration, Postgres for state.** Temporal gives retries, heartbeats, timers and a review gate that waits for days without holding a worker. Postgres answers product queries ("newest jobs first"). The cost is two systems that can disagree, closed by **guarded writes** (`UPDATE … WHERE status = …`), status writes that retry until they succeed, and a **reconciler**. _Alternative:_ SQS plus a step-state table, which means building timers, retries and visibility myself. ([Orchestration](05-workflow-orchestration.md), [Consistency](06-consistency-and-idempotency.md))
2. **Assume at-least-once everywhere.** SQS redelivers, Temporal retries activities, and browsers reconnect. Every handler is idempotent: job id = upload key = workflow ID, `INSERT … ON CONFLICT DO NOTHING`, and writes that match no row do nothing. Doing something twice costs only time. ([Upload and ingestion](04-upload-and-ingestion.md))
3. **Live updates as invalidations, not payloads.** Triggers fire `NOTIFY`, the API batches per 250 ms and sends only "job X changed"; the page refetches through the normal API. A missed or reordered event can never show stale data, and if the stream dies, the page falls back to polling. _Alternative:_ Redis or a broker, which is new infrastructure for a one-database system. ([Live updates](07-live-updates.md))

## 5. What broke and how I found it (60 s)

- **Spike:** `nonRetryableErrorTypes: ['UnsupportedMedia']` silently didn't match, because the SDK types a plain `Error` by its class name, so files that aren't media would have been retried 5 times. Fix: throw `ApplicationFailure` explicitly.
- **Stuck jobs:** status writes used to give up after 5 minutes, so a run could end while its job still said `running`. Fix: retry status writes forever, plus a reconciler on a Temporal Schedule for runs ended from outside.
- **Writing the docs:** a start that timed out at the API could still reach Temporal, so a run processed a job already marked failed. Fix: `markRunning` reports the status, and the run stops.
- **Code review for scale** (an audit of the whole codebase):
  - The reconciler rechecked the same 100 jobs waiting for review and never reached stuck ones. Fix: rotate by "last seen alive".
  - `GET /jobs` returned the whole table. Fix: keyset paging.
  - Hour-long transcodes read the source through a URL that dies with the worker's rotating credentials. Fix: download first.

## 6. Results, with numbers (30 s)

- Works end to end: upload → 10 steps → review → HLS playback, with live status and readable errors on every step.
- **928 unit and integration tests** (real SQL on PGlite, real ffmpeg, Temporal's time-skipping server) and **45 Playwright e2e tests** against a real AWS stage.
- Estimates, not measured yet: 1,000 uploads a day of 5-minute 1080p is ~200 GB in, ~400 GB of outputs, ~13 vCPUs busy on average (~50 at peak) and ~650 small database writes per job. Load tests with k6 are next; **replace these with measured numbers when I have them**.

## 7. What I'd do differently (30 s)

- **One job-state transition function from day one.** Three writers (ingestion, the status activities and the reconciler) each hand-wrote their own guards, and they drifted: the reconciler can complete a review for any open job, while `markReviewed` requires `awaiting_review`.
- **The review API told "accepted" from "recorded" too late.** At first, a slow database could turn a decision that counted into a `503`, and trying again into a `409`. It now answers `202`, and the same decision can be sent again.
- **Observability earlier:** traces across API → Temporal → worker, and a "why is this job stuck" dashboard.
- **Paging and source download from the start:** both were obvious once I thought about a month of data instead of a demo.

## Follow-ups to expect

| Question                             | Short answer                                                                                                                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Why Temporal and not a queue?        | Multi-step, hours-long, with a human gate: retries, timers and history for free. A single job → a queue is enough.                                             |
| What happens at 10x?                 | Worker CPU and S3 storage grow; the API and database barely do. Add transcode workers; the task queue absorbs bursts. ([Scaling](11-scaling-and-evolution.md)) |
| What if a worker dies mid-transcode? | Heartbeats stop, Temporal notices within 60 s and retries on another worker in a fresh temp folder.                                                            |
| How do you avoid duplicate jobs?     | The job ID is fixed before upload; insert is `ON CONFLICT DO NOTHING`; one workflow ID per job.                                                                |
| What was hardest?                    | Keeping Postgres and Temporal consistent: guarded writes, the reconciler, and the review-gate race. ([Consistency](06-consistency-and-idempotency.md))         |
| How did you test it?                 | SQL against PGlite with real migrations, real ffmpeg on tiny fixtures, workflows on time-skipping Temporal, e2e on a disposable AWS stage.                     |
| Security?                            | Signed, scoped uploads; uploads treated as hostile (no shell, pinned protocols and format); least-privilege roles per app. ([Security](09-security.md))        |

More in [Interview questions](12-interview-questions.md).
