# 1. Business domain

Before any boxes and arrows, a design needs a clear problem statement. This doc states the problem, names the actors and the vocabulary, models the core entities as state machines, and turns the whole thing into functional and non-functional requirements with rough numbers.

## The problem

A team receives raw audio and video files and has to publish them in a form people can actually watch: a thumbnail, a small preview, and adaptive streaming (HLS) at several qualities. Transcoding is slow, CPU-heavy and failure-prone. Files are large, sometimes corrupt and sometimes not media at all. Before anything goes out, a person checks the result and approves or rejects it.

The platform turns "I have a file" into "these outputs are ready, checked and playable", and shows every step along the way: what is running, what failed and why, and what it is waiting for.

This is the same shape as many real systems: an asset pipeline (YouTube or Vimeo ingest), document processing (OCR, then classification, then human review), or an order pipeline (payment, then fulfilment, then shipping). Long-running multi-step work with partial failures and a human in the loop is the core of all of them.

## Actors

| Actor             | What they do                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| **Uploader**      | Signs in and uploads an audio or video file. Watches the job progress.                               |
| **Reviewer (QC)** | Looks at the finished outputs and approves the job, or rejects it with a note.                       |
| **Operator**      | Sees failed jobs and their reasons, and moves set-aside upload events back for another try.          |
| **The system**    | Creates jobs from finished uploads, runs the steps, retries what can be retried and reconciles runs. |

Today these are all one person. There are no roles yet, and every signed-in user sees every job (see [Security](09-security.md)). Keeping the actors separate in the design makes multi-tenancy and roles a later addition rather than a rewrite.

## Ubiquitous language

Using the same words in code, UI, specs and conversation removes a whole class of bugs. These are the terms the code uses:

| Term                  | Meaning                                                                                                                                                   | In code                                    |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| **Upload**            | A file a user sends, before it becomes a job. It lands in the ingest bucket under `uploads/<jobId>` and expires after one day.                            | `uploadKey()`, `CreateUploadRequestSchema` |
| **Upload permission** | A signed form that lets the browser post exactly one file, of the declared type and at most the declared size, within 15 minutes.                         | `S3UploadStorage.createUploadPost`         |
| **Upload event**      | S3's notice that an upload finished, delivered through SQS, at least once.                                                                                | `IngestionService.handleMessage`           |
| **Job**               | The unit of work: one source file, its processing and its review. Its ID is reserved at upload time and is also the workflow ID.                          | `jobs` table, `JobSchema`                  |
| **Source**            | The uploaded file once promoted to long-term storage (`jobs/<id>/source`).                                                                                | `sourceKey()`                              |
| **Step**              | One node of the fixed processing graph, recorded per job with its status, attempt, progress and error.                                                    | `job_steps`, `STEP_NAMES`                  |
| **Output**            | A file a step produces under `jobs/<id>/outputs/`: thumbnail, preview, HLS renditions and the master playlist.                                            | `outputsPrefix()`                          |
| **Rendition**         | One HLS quality level (360p, 720p, 1080p) with a target height and bitrate.                                                                               | `HLS_RENDITIONS`                           |
| **Review (QC) gate**  | The point where processing waits, without a deadline, for a person's decision.                                                                            | `submitReview` Workflow Update             |
| **Set-aside event**   | An upload event that failed on every delivery and was moved to the dead-letter queue. Kept, not lost.                                                     | `SetAsideEventQueue`                       |
| **Redrive**           | Moving set-aside events back to the upload event queue for another try.                                                                                   | `StartMessageMoveTask`                     |
| **Reconcile**         | Bringing a job's status in line with a workflow run that ended without the workflow recording it (completed, failed, terminated, timed out or cancelled). | `reconcileJobs` workflow                   |
| **Stage**             | One deployed copy of the AWS resources: `dev` for the local apps, `e2e` for the test suite, `staging` for running everything in AWS.                      | `MediaIngestionStack`                      |

## The job state machine

A job's status is a small state machine with final states it never leaves. Getting this right is most of the design, because every component that writes status must respect it.

```mermaid
stateDiagram-v2
  [*] --> queued: upload event handled<br/>(job row inserted)
  queued --> running: markRunning<br/>(workflow started)
  queued --> failed: start failed after 5 deliveries,<br/>or a failure before markRunning
  running --> awaiting_review: every output that ran succeeded
  running --> failed: a step failed for good
  awaiting_review --> succeeded: approved
  awaiting_review --> rejected: rejected with a note
  succeeded --> [*]
  rejected --> [*]
  failed --> [*]
```

The statuses, and which of them are final, are defined once in `packages/contracts/src/jobs.ts`. The API, the worker and the web app all import them.

Design notes:

- **`rejected` is not `failed`.** A rejection is a business decision about good outputs. A failure is a technical problem. They mean different things to an operator, so they are separate final states. In Temporal, a rejection _completes_ the run with `{ status: 'rejected' }` and a failure _fails_ it (see [Workflow orchestration](05-workflow-orchestration.md#the-review-gate)).
- **`awaiting_review` is not final** and has no deadline. The run sleeps in Temporal and costs nothing while it waits.
- **Final means final.** Every status write in the system checks the current status in its `WHERE` clause. A late retry can never move a job out of `succeeded`, `rejected` or `failed` ([Consistency and idempotency](06-consistency-and-idempotency.md)).
- **The reconciler can close any open job.** When a run ended without its workflow recording the result, the reconciler copies the outcome to the job from `queued`, `running` or `awaiting_review`: a completed run becomes `succeeded` or `rejected`, and a failed, terminated, timed-out or cancelled run becomes `failed`. It is left out of the diagram to keep it readable ([Workflow orchestration](05-workflow-orchestration.md#reconciliation-the-safety-net)).
- **There is no `cancelled` state.** No user action cancels a job yet. A run terminated by an operator in the Temporal UI ends as `failed` ("Processing ended unexpectedly") through the reconciler.

## The step graph and step state machine

Every job runs the same ten steps, in a fixed graph shared by the worker, the API and the web app (`packages/contracts/src/steps.ts`):

```mermaid
flowchart LR
  promote[promote<br/>Store source] --> probe[probe<br/>Read metadata]
  probe --> thumbnail[thumbnail]
  probe --> preview[preview]
  probe --> h360[hls_360p]
  probe --> h720[hls_720p]
  probe --> h1080[hls_1080p]
  h360 --> playlist[hls_playlist]
  h720 --> playlist
  h1080 --> playlist
  thumbnail --> qc[qc_review<br/>waits for a person]
  preview --> captions[captions]
  preview --> qc
  captions --> qc
  playlist --> qc
```

Each step has its own lifecycle:

```mermaid
stateDiagram-v2
  [*] --> pending: job starts running<br/>(10 rows inserted)
  pending --> running: activity attempt starts<br/>(qc_review: outputs ready)
  running --> running: retry (attempt + 1,<br/>last error kept)
  running --> succeeded: done (qc_review: approved)
  running --> failed: workflow gives up<br/>(qc_review: rejected, "Rejected: note")
  pending --> skipped: not needed for this source,<br/>or an upstream step failed
  succeeded --> [*]
  failed --> [*]
  skipped --> [*]
```

Business rules encoded in the graph (`apps/worker/src/workflows/plan.ts`):

- **Audio-only sources** get a `preview` (AAC audio in an MP4 container) and `captions`. Thumbnail, HLS and the playlist are `skipped`.
- **Never upscale.** A rendition taller than the source is `skipped`, except `hls_360p`, which always runs so every video has a stream.
- **A failed output does not stop the others.** A broken preview still leaves a playable HLS stream, so the operator can see what worked. The job fails only after every output step has ended, with the first failure in step order as its message (for example `preview: Transcoding failed`, or `thumbnail: Could not create the thumbnail`).
- **Captions never decide the job.** `captions` is an analysis step: a reviewer can judge a stream without it, so a Transcribe outage shows as a `failed` step and the job still reaches review (_add-captions D5_).
- **Captions need speech and a limit.** `captions` is `skipped` for a source with no audio or over an hour long.
- **`skipped` keeps the graph stable.** The graph never changes shape per job. The UI always shows ten nodes, and `skipped` means "not needed here". The alternative, a dynamic graph, would make every job page look different and the code that draws it harder (_pipeline D1_).

## Functional requirements

1. A signed-in user can upload an audio or video file of up to 500 MiB.
2. A finished upload becomes exactly one job, however often its event is delivered.
3. Each job runs the step graph, records each step's status, attempt, progress and last error, and stores its outputs.
4. Outputs: a JPEG thumbnail, a preview (H.264/AAC MP4, or AAC audio only), and HLS at 360p, 720p and 1080p where the source allows, with a master playlist. Captions (WebVTT) when the source has audio and is at most an hour long.
5. A reviewer approves a job, or rejects it with a required note. A decision is accepted only while the job awaits review, and only once.
6. The jobs list and job page update within about two seconds of any change, without reloading.
7. Failed jobs show a short, human-readable reason. They never show a stack trace.
8. Upload events that fail on every delivery are kept and can be listed and redriven.
9. Jobs whose workflow run ended from outside are brought to a final status automatically.

The full, testable form of each requirement is in [`openspec/specs/`](../openspec/specs) (for example `jobs/spec.md` and `media-processing/spec.md`).

## Non-functional requirements

| Quality           | Target and how it is met                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Durability**    | No accepted upload is lost silently. Events stay in SQS until handled, then in the DLQ for 14 days. Workflow progress survives worker and Temporal restarts. |
| **Correctness**   | One job per upload, one run per job, and final statuses never change, under retries and duplicate deliveries.                                                |
| **Latency (UI)**  | A change reaches open pages in about half a second (two 250 ms batching windows), and in at most 2 s by spec. Polling every 2 s is the fallback.             |
| **Latency (API)** | Request handlers do no media work. The slowest normal request, `POST /jobs/:id/review`, waits up to 10 s for the workflow's answer.                          |
| **Throughput**    | Bounded per worker: `TRANSCODE_CONCURRENCY` (default 2) transcodes at once. More work queues instead of overloading the CPU.                                 |
| **Availability**  | The API keeps serving reads while Temporal is down. Uploads keep landing while the API is down, because events wait in SQS.                                  |
| **Security**      | Least-privilege IAM per app, short-lived signed links, no long-lived AWS keys, and an HttpOnly rotating refresh token.                                       |
| **Operability**   | Every step's attempts and errors are visible on the job page. Temporal's UI shows the full history of every run.                                             |
| **Cost**          | Dev stages are disposable (`pnpm infra:destroy`), and uploads expire from the landing bucket after a day.                                                    |

## Back-of-envelope estimates

These numbers are illustrative: the project is single-user today, and the k6 load tests are planned work. Practising the estimate matters more than the exact values. Assume a mid-sized team: **1,000 uploads a day**, averaging **5 minutes** of 1080p video at about **200 MB** each.

**Storage**

- Sources: 1,000 × 200 MB = **200 GB a day**, about 6 TB a month if kept forever.
- Outputs: HLS at 5.0 + 2.8 + 0.8 Mbit/s plus 3 × 128 kbit/s of audio is about 9 Mbit/s, or 1.1 MB per second of video. For 300 s that is about 340 MB, plus a preview of about 60 MB. Call it **~400 MB per job**, so 400 GB a day.
- Outputs are bigger than sources. Retention and storage classes (S3 Intelligent-Tiering, deleting renditions nobody watches) matter more than any compute choice.
- The landing bucket holds at most about a day of uploads, because of the expiry rule.

**Compute**

- A `veryfast` x264 encode of 1080p runs at roughly real-time to 2× on one modest vCPU. Four encodes of 300 s (preview and three renditions) take about **15–20 CPU-minutes per job**.
- 1,000 jobs a day is about 300 CPU-hours a day, or **~13 vCPUs busy on average**. Uploads are bursty (office hours), so plan for 3–4× at peak: around 50 vCPUs, or about 25 workers at `TRANSCODE_CONCURRENCY=2`.
- That is why transcodes have their own task queue with a concurrency limit: the queue absorbs a burst, and adding workers drains it faster ([Workflow orchestration](05-workflow-orchestration.md#two-task-queues-backpressure-by-design)).

**Database**

- Writes per job: 1 job insert, 10 step inserts, about 30 status updates, plus progress updates every 2 s per running transcode (300 s ÷ 2 s × 4 steps ≈ 600). So **~650 small writes per job**, about 650,000 a day, or under 8 per second on average. Postgres handles that easily.
- Each write fires a `NOTIFY`. The API batches these per 250 ms window, so browser traffic does not grow with the write rate ([Live updates](07-live-updates.md)).

**Temporal**

- About 15 activities per job, each with a few history events, so about 100 history events per run. 1,000 runs a day is small for any Temporal cluster.

**Network**

- Ingress: 200 GB a day straight to S3, which never touches the API.
- Egress: playback goes from S3 (later through CloudFront) straight to browsers. The API serves only playlists, which are a few KB each.

The estimate's conclusion matches the architecture. The expensive resources are worker CPU and S3 storage, and both scale independently of the API and the database.

## Check yourself

Answer out loud first, then open the answer.

<details>
<summary><strong>Why are `rejected` and `failed` two different statuses?</strong></summary>

A rejection is a decision about outputs that work. A failure is a technical problem. An operator reacts to one and not the other, and the run agrees: a rejection completes it, a failure fails it.

</details>

<details>
<summary><strong>Which resources would a hundred times more uploads use up first?</strong></summary>

Worker CPU, then storage. Each job costs 15 to 20 CPU-minutes and about 600 MB, but only around 650 small database writes. That is why transcodes have their own queue, and why the API never touches file bytes.

</details>

<details>
<summary><strong>Why does every job show ten steps, even an audio file?</strong></summary>

A fixed graph keeps the page, the queries and the tests the same for every job. A step that is not needed is `skipped`, which also tells the user it was left out on purpose.

</details>
